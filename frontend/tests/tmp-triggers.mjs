/**
 * Trigger-engine sync checks: base/escalation → notifexp create, in-place
 * full-doc PUT edits, toggle-GET state, DELETE on deconfigure, ref
 * persistence, legacy-config migration.
 */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const browser = await chromium.launch()

// ─── Phase A: fresh account, configure base → create/update/delete ────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const saves = []
  const counters = await stubPlatform(page, {
    onSave: (body) => saves.push(body),
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(600)

  const row = page.locator('tbody tr', { hasText: 'Cooling Fan A1810' })

  // Configure the Base Limit (recipients + occurrence value).
  await row.locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  check('base popover titled Base Limit', (await popover.textContent())?.includes('Base Limit'))
  check('no occurrence input (derived)', (await popover.locator('.occ-row input').count()) === 0)
  const baseTime = await popover.locator('.buffer-row input').inputValue()
  check('base duration prefilled 30 minutes', baseTime === '30', baseTime)
  const hint = await popover.locator('.occ-hint').textContent()
  check('derived occ hint 180', hint?.includes('180 occurrences') === true, hint)
  await popover.getByTestId('recipient-list').locator('.recipient-row', { hasText: 'Devi lal gadri' }).click()
  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(200)

  const baseCellText = await row.locator('.col-base .esc-card').textContent()
  check('base cell shows 30min + contact', baseCellText?.includes('30min') && baseCellText?.includes('Devi'), baseCellText)

  // Enable → save (800ms debounce) → sync creates one trigger per severity.
  await row.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2200)

  const creates = writes.filter((w) => w.method === 'POST')
  check('exactly 2 creates (warning + critical, D35 only)', creates.length === 2, writes)
  const warningPost = creates.find((w) => w.body.rightExp === 4.5)
  const criticalPost = creates.find((w) => w.body.rightExp === 11.2)
  check('warning + critical limits from metadata', Boolean(warningPost && criticalPost), creates.map((c) => c.body.rightExp))

  if (warningPost) {
    const b = warningPost.body
    check('leftExp devID_channel', b.leftExp === 'FLVM_A1810_D35', b.leftExp)
    check('title: sensor Warn devID channel (SMS-safe)', b.title === 'Velocity Warn FLVM_A1810 D35', b.title)
    check('customShow calibration form', b.customShow === '1*FLVM_A1810_D35+0', b.customShow)
    check('operator 2 / borderCross / type 1', b.operator === 2 && b.nType === 'borderCross' && b.type === 1)
    check('condition string', b.condition === 'Processed Reading g 4.5', b.condition)
    check('base occValue derived 180 (30min / 10s)', b.occValue === 180, b.occValue)
    check(
      'message: limit + duration only, within the SMS budget',
      b.message === 'Above 4.5 mm-s for 30min',
      b.message,
    )
    check('scope carries last value', b.scope?.FLVM_A1810_D35 === '3.2', b.scope)
    check('eventTags resolved by name', JSON.stringify(b.eventTags) === '["ev1"]', b.eventTags)
    const contact = b.selectedContacts?.[0]
    check(
      'selectedContacts is the FULL contact',
      contact?._id === 'c1' &&
        contact?.name === 'Devi lal gadri' &&
        JSON.stringify(contact?.emails) === '["devi@iosense.io"]' &&
        Array.isArray(contact?.mobiles) &&
        Array.isArray(contact?.whatsapp) &&
        Array.isArray(contact?.calls),
      contact,
    )
    check('no escalation matrix yet', b.activeEscalation === false && b.escalationMatrix.length === 0)
    check('timezone set', typeof b.timezone === 'string' && b.timezone.length > 0, b.timezone)
    check('deviceData from device sensor list', b.deviceData?.[0]?.sensorId === 'D35' && b.deviceData?.[0]?.sensorName === 'Velocity', b.deviceData)
  }
  check('critical eventTag ev2', JSON.stringify(criticalPost?.body.eventTags) === '["ev2"]', criticalPost?.body.eventTags)
  check('creates POST WITHOUT state (engine rejects it)', creates.every((w) => w.body.state === undefined), creates.map((w) => w.body.state))
  check('creates POST WITHOUT escalationType (engine rejects it)', creates.every((w) => !('escalationType' in w.body)))
  check('creates carry tags hidden', creates.every((w) => JSON.stringify(w.body.tags) === '["hidden"]'), creates.map((w) => w.body.tags))

  // Ref persistence: a save body must carry the created ids.
  const withRefs = saves.filter((s) => s?.config?.cbmAlerts?.triggers?.FLVM_A1810?.velocity?.D35)
  const refs = withRefs.at(-1)?.config.cbmAlerts.triggers.FLVM_A1810.velocity.D35
  check('trigger ids persisted in config', Boolean(refs?.warning?.id && refs?.critical?.id), saves.at(-1)?.config?.cbmAlerts?.triggers)

  // Add escalation level 1. Under 'baseRepeats' timing the level must be a
  // WHOLE multiple of the 30min base, so 1hr (= 2 repeats), not 45min.
  // edits are IN-PLACE — GET the
  // full doc (state flips), PUT it back with the matrix, toggle-GET to
  // restore state (PUT ignores `state`; probe-proven 2026-08-18).
  writes.length = 0
  const savesBeforeEdit = saves.length
  await row.locator('.col-escalation .esc-card').first().click()
  await popover.waitFor()
  await popover.locator('.buffer-row input').fill('60')
  await popover.getByTestId('recipient-list').locator('.recipient-row', { hasText: 'Vijay Chintala' }).click()
  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(2200)

  const editPuts = writes.filter((w) => w.method === 'PUT')
  const editGets = writes.filter((w) => w.method === 'GET')
  check(
    'edit → 2 in-place PUTs + 4 GETs (doc fetch + state restore), ZERO deletes/creates',
    editPuts.length === 2 && editGets.length === 4 && writes.every((w) => w.method !== 'DELETE' && w.method !== 'POST'),
    writes.map((w) => [w.method, w.id]),
  )
  check(
    'PUTs target the STORED ids',
    editPuts.every((w) => [refs?.warning?.id, refs?.critical?.id].includes(w.id)),
    editPuts.map((w) => w.id),
  )
  check(
    'PUT body is the FULL doc (server fields passed through)',
    editPuts.every((w) => w.body.added_by && w.body.orgHostName && w.body.__v === 0),
    Object.keys(editPuts[0]?.body ?? {}),
  )
  check(
    'state restored ON after each edit (last GET per id landed on)',
    refs?.warning?.id != null && editGets.filter((w) => w.id === refs.warning.id).at(-1)?.state === 'on',
    editGets.map((w) => [w.id, w.state]),
  )
  check('phase A saves grew', saves.length > savesBeforeEdit)
  const matrix = editPuts[0]?.body.escalationMatrix
  check(
    'matrix condition: occ is the BASE REPEAT COUNT (60min / 30min base = 2)',
    matrix?.length === 1 &&
      matrix[0].level === 1 &&
      matrix[0].type === 'occurrenceWithTill' &&
      JSON.stringify(matrix[0].condition) === JSON.stringify({ occValue: 2, timeFormat: 'minute', time: 60 }),
    matrix,
  )
  // Matrix text is SMS-safe too: "Esc{n}" replaces the channel in the
  // title, the message carries the level's own duration, and the unit is
  // engine-safe ("mm-s").
  check(
    'matrix title: Esc1 + sensor/severity/devID',
    matrix?.[0]?.title === 'Esc1 Velocity Warn FLVM_A1810',
    matrix?.[0]?.title,
  )
  check(
    'matrix message: limit + level duration, engine-safe unit',
    matrix?.[0]?.message === 'Above 4.5 mm-s for 60min',
    matrix?.[0]?.message,
  )
  check(
    'no em dash reaches any matrix string',
    (matrix ?? []).every((e) => ![e.title, e.message, e.description].some((t) => /[—–]/.test(t))),
    JSON.stringify(matrix?.[0]),
  )
  check(
    'matrix description keeps the (devID/channel/severity) marker',
    matrix?.[0]?.description?.includes('(FLVM_A1810/D35/warning)') === true,
    matrix?.[0]?.description,
  )
  check('matrix contacts resolved (Vijay)', matrix?.[0]?.selectedContacts?.[0]?._id === 'c2', matrix?.[0]?.selectedContacts)
  check(
    'matrix eventTags carry the sensor-severity tag AND the 1st Escalation tag',
    editPuts.every((w) => {
      const tags = w.body.escalationMatrix?.[0]?.eventTags
      return Array.isArray(tags) && tags.length === 2 && ['ev1', 'ev2'].includes(tags[0]) && tags[1] === 'ev9'
    }),
    editPuts.map((w) => w.body.escalationMatrix?.[0]?.eventTags),
  )
  check('activeEscalation true with matrix', editPuts[0]?.body.activeEscalation === true)

  // Refs keep the SAME ids (in-place update), hash refreshed, state on.
  const refsAfterEdit = saves
    .filter((s) => s?.config?.cbmAlerts?.triggers?.FLVM_A1810?.velocity?.D35)
    .at(-1)?.config.cbmAlerts.triggers.FLVM_A1810.velocity.D35
  check(
    'ref ids STABLE after in-place update, state on',
    Boolean(refsAfterEdit?.warning?.id) &&
      refsAfterEdit.warning.id === refs?.warning?.id &&
      refsAfterEdit.warning.state === 'on',
    { before: refs, after: refsAfterEdit },
  )

  // Disable → ONE toggle GET per trigger (state off); refs kept.
  writes.length = 0
  saves.length = 0
  await row.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2200)
  const offToggles = writes.filter((w) => w.method === 'GET')
  check('disable → 2 toggle GETs, nothing else', offToggles.length === 2 && writes.length === 2, writes)
  check('toggles landed on state off', offToggles.every((w) => w.state === 'off'), offToggles.map((w) => w.state))
  const triggersAfterOff = saves.at(-1)?.config?.cbmAlerts?.triggers
  check(
    'refs KEPT while disabled, state tracked off',
    triggersAfterOff?.FLVM_A1810?.velocity?.D35?.warning?.id === refsAfterEdit?.warning?.id &&
      triggersAfterOff?.FLVM_A1810?.velocity?.D35?.warning?.state === 'off',
    triggersAfterOff,
  )

  // Re-enable → 2 toggle GETs back to on (same ids, no churn).
  writes.length = 0
  await row.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2200)
  const onToggles = writes.filter((w) => w.method === 'GET')
  check('re-enable → 2 toggle GETs to on', onToggles.length === 2 && writes.length === 2 && onToggles.every((w) => w.state === 'on'), writes)

  // Ghost trigger: someone deletes the CRITICAL trigger directly on the
  // platform (its toggle GET then answers 200 {success:false}, like live).
  // Disabling must not hard-fail: the healthy trigger toggles off, the
  // ghost's ref is cleared with a warning — never a failed-op banner.
  counters.vanishTrigger(refsAfterEdit.critical.id)
  writes.length = 0
  saves.length = 0
  await row.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2600)
  const ghostRefs = saves.at(-1)?.config?.cbmAlerts?.triggers?.FLVM_A1810?.velocity?.D35
  check(
    'ghost on disable → healthy ref kept off, ghost ref cleared',
    ghostRefs?.warning?.state === 'off' && ghostRefs?.critical == null,
    ghostRefs,
  )
  const headerText = await page.locator('.page-header-actions').textContent()
  check('ghost is handled, not a failed op', !headerText?.includes('failed'), headerText)

  // The warning indicator opens the issues panel: one ROW per warning with
  // the device/slot prefix bolded (no more run-on tooltip blob).
  await page.getByTestId('sync-issues-toggle').click()
  const issuesPanel = page.getByTestId('sync-issues-panel')
  await issuesPanel.waitFor()
  if (process.env.SHOT) {
    await page.screenshot({ path: process.env.SHOT, clip: { x: 640, y: 0, width: 860, height: 430 } })
  }
  // The panel drops out of the header and must paint ABOVE the KPI tiles
  // (the header used to clip it and the cards used to win the stack).
  const panelBox = await issuesPanel.boundingBox()
  const kpiBox = await page.getByTestId('summary-cards').boundingBox()
  const topmost = await page.evaluate(
    ({ x, y }) => (document.elementFromPoint(x, y)?.closest('[data-testid="sync-issues-panel"]') ? 'panel' : 'covered'),
    { x: panelBox.x + panelBox.width / 2, y: Math.max(kpiBox.y + 6, panelBox.y + 6) },
  )
  check(
    'issues panel paints above the KPI tiles (not clipped by the header)',
    panelBox.y + panelBox.height > kpiBox.y && topmost === 'panel',
    { panelBox, kpiTop: kpiBox.y, topmost },
  )

  const issueRows = issuesPanel.locator('.sync-issues-row')
  check(
    'issues panel: one row per warning, slot prefix bolded',
    (await issueRows.count()) === 1 &&
      ((await issueRows.first().locator('.sync-issues-slot').textContent()) ?? '').includes('D35') &&
      ((await issueRows.first().locator('.sync-issues-detail').textContent()) ?? '').includes('missing'),
    await issuesPanel.textContent(),
  )
  await page.locator('.page-title').click()
  check('issues panel closes on outside click', (await issuesPanel.count()) === 0)

  // Re-enable: the healthy trigger toggles on; the ghost slot RECREATES.
  writes.length = 0
  saves.length = 0
  await row.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2600)
  const healPosts = writes.filter((w) => w.method === 'POST')
  const healToggles = writes.filter((w) => w.method === 'GET' && w.state === 'on')
  check('ghost recreated on re-enable → 1 POST + 1 toggle GET', healPosts.length === 1 && healToggles.length === 1, writes.map((w) => [w.method, w.id]))
  const healedRefs = saves.at(-1)?.config?.cbmAlerts?.triggers?.FLVM_A1810?.velocity?.D35
  check(
    'healed ref: NEW id, state on',
    Boolean(healedRefs?.critical?.id) &&
      healedRefs.critical.id !== refsAfterEdit.critical.id &&
      healedRefs.critical.state === 'on',
    { ghost: refsAfterEdit?.critical?.id, healed: healedRefs?.critical },
  )

  // Deconfigure (remove the base) → NOW the triggers are deleted.
  writes.length = 0
  saves.length = 0
  await row.locator('.col-base .esc-card').click()
  await popover.waitFor()
  await popover.getByRole('button', { name: 'Remove', exact: true }).click()
  await page.waitForTimeout(2200)
  const deletes = writes.filter((w) => w.method === 'DELETE')
  check('base removal → 2 DELETEs', deletes.length === 2, writes)
  const lastTriggers = saves.at(-1)?.config?.cbmAlerts?.triggers
  check('refs removed after deconfigure', !lastTriggers?.FLVM_A1810, lastTriggers)
  // Removing the base removes the WHOLE alert — the escalation levels must
  // not linger in the config or the cells (the engine trigger holding the
  // matrix is already gone).
  const entryAfterRemove = saves.at(-1)?.config?.cbmAlerts?.devices?.FLVM_A1810?.velocity
  check(
    'escalations cleared with the base',
    (entryAfterRemove?.escalations ?? []).length === 0 && entryAfterRemove?.base === undefined,
    entryAfterRemove,
  )
  const escCellText = await row.locator('.col-escalation .esc-card').first().textContent()
  check('escalation cell shows empty after base removal', !escCellText?.includes('30min'), escCellText)

  check('phase A console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase B: legacy config migration + no-base and no-load-sync rules ────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const saves = []
  const legacyConfig = {
    version: 1,
    devices: {
      FLVM_A1810: {
        velocity: { enabled: true, escalations: [{ afterMinutes: 120, recipients: ['vijay@iosense.io'] }] },
        // Stub account spells the category "Acceleration" (double-c) while
        // CBM_CONFIG says "Aceleration" — alias matching must bridge it.
        acceleration: {
          enabled: true,
          base: { occValue: 180, time: 30, timeFormat: 'minute', recipients: ['vijay@iosense.io'] },
          escalations: [],
        },
      },
      FLVM_A1811: {
        velocity: { enabled: true, escalations: [] },
      },
    },
  }
  const counters = await stubPlatform(page, {
    alertConfig: legacyConfig,
    onSave: (body) => saves.push(body),
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)

  check('no trigger writes on load', counters.notifexp === 0, counters.notifexp)

  // Drift detected read-only on load → pending indicator (4 = D35+D39 × 2 severities).
  const pendingBtn = page.locator('.sync-status-button')
  const pendingText = await pendingBtn.textContent().catch(() => null)
  check(
    'pending indicator on load (4 updates, Sync now)',
    pendingText?.includes('4 trigger updates pending') === true && pendingText?.includes('Sync now') === true,
    pendingText,
  )

  const fanRow = page.locator('tbody tr', { hasText: 'Cooling Fan A1810' })
  const baseText = await fanRow.locator('.col-base .esc-card').textContent()
  check('legacy config seeds base from L1 (30min)', baseText?.includes('30min') && baseText?.includes('Vijay'), baseText)
  const escText = await fanRow.locator('.col-escalation .esc-card').first().textContent()
  check('legacy 120min renders as 2hr', escText?.includes('2hr'), escText)

  // Touch the migrated device (toggle off/on) → sync creates its triggers;
  // the enabled-but-no-base device must produce NOTHING.
  await fanRow.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(1000)
  await fanRow.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2400)

  const posts = writes.filter((w) => w.method === 'POST')
  check(
    'sync writes only the migrated device (velocity + acceleration)',
    posts.length === 4 && posts.every((w) => w.body.devID === 'FLVM_A1810'),
    writes.map((w) => [w.method, w.body?.devID ?? w.id]),
  )
  const accelPost = posts.find((w) => w.body.leftExp === 'FLVM_A1810_D39' && w.body.rightExp === 9.8)
  check(
    'acceleration category resolved via alias spelling (ev3)',
    JSON.stringify(accelPost?.body.eventTags) === '["ev3"]',
    accelPost?.body.eventTags,
  )
  const velPost = posts.find((w) => w.body.leftExp === 'FLVM_A1810_D35' && w.body.rightExp === 4.5)
  const migrated = velPost?.body.escalationMatrix?.[0]
  check(
    'migrated level condition: 2hr over a 30min base = 4 base repeats',
    JSON.stringify(migrated?.condition) === JSON.stringify({ occValue: 4, timeFormat: 'hour', time: 2 }),
    migrated?.condition,
  )
  check('migrated base contacts = L1 (Vijay)', velPost?.body.selectedContacts?.[0]?._id === 'c2', velPost?.body.selectedContacts)
  const refMap = saves.at(-1)?.config?.cbmAlerts?.triggers
  check('refs stored only under the writing device', Boolean(refMap?.FLVM_A1810) && !refMap?.FLVM_A1811, refMap)

  check('phase B console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase D: platform 500 on DELETE of an already-gone trigger ──────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const saves = []
  await stubPlatform(page, {
    alertConfig: {
      version: 1,
      devices: {
        // No base → the slot is DECONFIGURED: stored refs must be deleted.
        FLVM_A1810: { velocity: { enabled: true, escalations: [] } },
      },
      // Stale refs pointing at triggers the platform 500s on deleting.
      triggers: {
        FLVM_A1810: {
          velocity: {
            D35: {
              warning: { id: 'trg-stale-w', hash: 'stale' },
              critical: { id: 'trg-stale-c', hash: 'stale' },
            },
          },
        },
      },
    },
    notifexpDelete500: true,
    onSave: (body) => saves.push(body),
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.locator('.sync-status-button').click()
  await page
    .locator('.page-header-actions', { hasText: 'Triggers synced' })
    .waitFor({ timeout: 20000 })

  const deletes500 = writes.filter((w) => w.method === 'DELETE' && w.status === 500)
  check('DELETE 500s were verified as already-gone', deletes500.length === 2, writes)
  const refs = saves.at(-1)?.config?.cbmAlerts?.triggers
  check('stale refs cleared despite the 500s', !refs?.FLVM_A1810, refs)
  // The simulated 500/404 responses log as resource errors — expected here.
  const unexpected = errors.filter((e) => !/Failed to load resource/.test(e))
  check('phase D console clean (ignoring simulated 500/404)', unexpected.length === 0, unexpected)
  await page.close()
}

// ─── Phase C: duplicate-title fallback (account-wide unique simulation) ───
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const policy = {
    enabled: true,
    base: { occValue: 180, time: 30, timeFormat: 'minute', recipients: ['devi@iosense.io'] },
    escalations: [],
  }
  await stubPlatform(page, {
    alertConfig: {
      version: 1,
      devices: {
        FLVM_A1810: { velocity: policy },
        FLVM_A1811: { velocity: policy },
      },
    },
    enforceUniqueTitles: true,
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.locator('.sync-status-button').click()
  await page.waitForTimeout(4000)

  const created = writes.filter((w) => w.method === 'POST' && !w.rejected)
  const rejected = writes.filter((w) => w.rejected)
  const titles = created.map((w) => w.body.title).sort()
  check('4 triggers created', created.length === 4, titles)
  check('devID titles are unique by design — zero rejects', rejected.length === 0, rejected.length)
  check(
    'each device owns its own titles',
    titles.includes('Velocity Warn FLVM_A1810 D35') &&
      titles.includes('Velocity Warn FLVM_A1811 D35') &&
      titles.includes('Velocity Crit FLVM_A1810 D35') &&
      titles.includes('Velocity Crit FLVM_A1811 D35'),
    titles,
  )
  check('phase C console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase E: ghost refs + stale hash → replace (delete + re-create) ──────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const saves = []
  await stubPlatform(page, {
    alertConfig: {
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
      // Refs point at triggers the engine no longer has; the stale hash
      // classifies them as REPLACE ops (delete tolerated, then re-create).
      triggers: {
        FLVM_A1810: {
          velocity: {
            D35: {
              warning: { id: 'trg-ghost-w', hash: 'stale' },
              critical: { id: 'trg-ghost-c', hash: 'stale' },
            },
          },
        },
      },
    },
    onSave: (body) => saves.push(body),
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.locator('.sync-status-button').click()
  await page
    .locator('.page-header-actions', { hasText: 'Triggers synced' })
    .waitFor({ timeout: 20000 })

  const ghostDeletes = writes.filter((w) => w.method === 'DELETE')
  const posts = writes.filter((w) => w.method === 'POST')
  check('ghost refs deleted then re-created (no PUTs)', ghostDeletes.length === 2 && posts.length === 2 && writes.every((w) => w.method !== 'PUT'), writes)
  const refs = saves.at(-1)?.config?.cbmAlerts?.triggers?.FLVM_A1810?.velocity?.D35
  check(
    'refs rotated off the ghost ids (self-healed)',
    Boolean(refs?.warning?.id) && refs.warning.id !== 'trg-ghost-w' && refs.critical.id !== 'trg-ghost-c',
    refs,
  )
  // The ghost-id doc fetch 404s by design (that's what routes the op onto
  // the delete+recreate fallback) — the browser logs those as resource
  // errors; anything else must be clean.
  const realErrors = errors.filter((e) => !/404/.test(e))
  check('phase E console clean (ignoring designed ghost 404s)', realErrors.length === 0, errors)
  await page.close()
}

// ---------------------------------------------------------------------------
// Phase F — sanitizeTriggerText covers EVERY engine-rejected character, not
// just dashes: sensor display names like "Vertical RMS Velocity (mm/s)"
// carry a slash into title AND message (live "Invalid data" on FLVM_A2565).
{
  const page = await browser.newPage()
  await stubPlatform(page)
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  const out = await page.evaluate(() =>
    import('/src/services/triggers.ts').then((m) => ({
      slash: m.sanitizeTriggerText('Vertical RMS Velocity (mm/s) (Warning) [FLVM_A2565]'),
      squared: m.sanitizeTriggerText('Acceleration (m/s²)'),
      degree: m.sanitizeTriggerText('Temp 30°C — high'),
    })),
  )
  check(
    'sensor-name slash sanitized in composed text',
    out.slash === 'Vertical RMS Velocity (mm-s) (Warning) [FLVM_A2565]',
    out.slash,
  )
  check('superscript two sanitized', out.squared === 'Acceleration (m-s2)', out.squared)
  check('degree sign and dash sanitized', out.degree === 'Temp 30 deg C - high', out.degree)
  await page.close()
}

await browser.close()
