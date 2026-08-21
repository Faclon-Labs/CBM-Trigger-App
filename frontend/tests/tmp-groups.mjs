/**
 * Contact groups (tabbed recipient picker + payload resolution) and the
 * Grouped device view (cluster rows, Mixed markers, apply-to-all).
 */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const browser = await chromium.launch()

// ─── Phase A: contact groups in the recipient picker ─────────────────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  await stubPlatform(page, { onTriggerWrite: (w) => writes.push(w) })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(800)

  const row = page.locator('tbody tr', { hasText: 'Cooling Fan A1810' })
  await row.locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()

  // Chrome-style tabs: Contacts | Groups.
  const tabs = popover.getByTestId('picker-tabs')
  check('picker tabs rendered', await tabs.isVisible())
  await tabs.getByRole('tab', { name: 'Groups' }).click()
  const groupList = popover.getByTestId('group-list')
  await groupList.waitFor()
  const groupsText = await groupList.textContent()
  check(
    'groups listed with member counts',
    groupsText?.includes('Group A') === true &&
      groupsText?.includes('2 members') === true &&
      groupsText?.includes('Group B') === true,
    groupsText,
  )

  // Selecting a group materializes its members as recipient chips.
  await groupList.locator('.recipient-row', { hasText: 'Group A' }).click()
  const chips = await popover.getByTestId('selected-recipients').textContent()
  check(
    'group members become chips (incl. group-only contact)',
    chips?.includes('Devi lal gadri') === true && chips?.includes('Gopesh Vijay') === true,
    chips,
  )
  const checked = await groupList
    .locator('.recipient-row', { hasText: 'Group A' })
    .locator('input')
    .evaluate((el) => el.checked)
  check('group shows checked when all members selected', checked === true)

  // Save + enable → trigger payload resolves the group-only contact.
  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(200)
  await row.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2400)
  const post = writes.find((w) => w.method === 'POST')
  const emails = post?.body.selectedContacts?.map((c) => c.emails[0]).sort()
  check(
    'payload resolves group-only member to a FULL contact',
    JSON.stringify(emails) === JSON.stringify(['devi@iosense.io', 'gopesh@iosense.io']),
    emails,
  )
  check('phase A console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase B: grouped device view ────────────────────────────────────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const saves = []
  await stubPlatform(page, {
    // One device carries an override so it forms its OWN group.
    alertConfig: {
      version: 1,
      devices: {
        FLVM_A1810: {
          velocity: { enabled: false, escalations: [], thresholdOverride: { warning: 7.1 } },
        },
      },
    },
    onSave: (body) => saves.push(body),
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(800)

  // Switch to the Cluster view (chip switch in the filter bar).
  await page.getByTestId('view-tabs').getByRole('button', { name: 'Cluster' }).click()
  // The selected segment must read as a white pill on the grey track — the
  // SDK's own end-segment rules have out-specified this fill before.
  // (Wait out the 140ms fill transition or the read lands mid-animation.)
  await page.waitForTimeout(300)
  const segments = await page.evaluate(() => {
    const out = {}
    for (const b of document.querySelectorAll('.filter-viewmode .fds-switch-btn')) {
      const c = getComputedStyle(b)
      out[b.textContent.trim()] = { bg: c.backgroundColor, pressed: b.getAttribute('aria-pressed') }
    }
    return out
  })
  check(
    'selected segment is a white chip, unselected stays transparent',
    segments.Cluster?.bg === 'rgb(255, 255, 255)' &&
      segments.Cluster?.pressed === 'true' &&
      segments.Device?.bg === 'rgba(0, 0, 0, 0)',
    segments,
  )
  const table = page.getByTestId('grouped-table')
  await table.waitFor()
  const text = await table.textContent()
  check(
    'groups named {Area} {Type} {Sensor} {w}/{c}',
    text?.includes('Boiler Electrical Velocity 4.5/11.2') === true &&
      text?.includes('Boiler Mechanical Velocity 7.1/11.2') === true &&
      text?.includes('Boiler Mechanical Velocity 4.5/11.2') === true,
    text,
  )
  check('no Area/Asset Type columns in grouped view', !(await table.textContent())?.includes('Asset Type'))

  const electricalGroup = table.locator('tbody tr', { hasText: 'Boiler Electrical Velocity 4.5/11.2' })
  check('member counts shown', (await electricalGroup.textContent())?.includes('2 devices') === true, await electricalGroup.textContent())

  // Configure the electrical group's base → applies to BOTH member devices.
  await electricalGroup.locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  check('popover addresses the group', (await popover.textContent())?.includes('2 devices') === true)
  await popover.getByTestId('recipient-list').locator('.recipient-row', { hasText: 'Vijay Chintala' }).click()
  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(1200)
  const savedDevices = saves.at(-1)?.config?.cbmAlerts?.devices
  const groupDevs = ['FLVM_A1811', 'FLVM_A1813'] // the two Electrical motors
  check(
    'base applied to every group member',
    groupDevs.every((id) => savedDevices?.[id]?.velocity?.base?.recipients?.includes('vijay@iosense.io')),
    savedDevices && Object.keys(savedDevices),
  )

  // Enable the whole group via its status switch → triggers for each member.
  writes.length = 0
  await electricalGroup.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2600)
  const posts = writes.filter((w) => w.method === 'POST')
  check(
    'group enable creates triggers for every member (2 devices × 2 severities)',
    posts.length === 4 && new Set(posts.map((w) => w.body.devID)).size === 2,
    posts.map((w) => w.body.devID),
  )

  // Mixed marker: change ONE member's base → the group shows Mixed.
  await page.getByTestId('view-tabs').getByRole('button', { name: 'Device' }).click()
  await page.getByTestId('inventory-table').waitFor()
  const motorRow = page.locator('tbody tr', { hasText: 'Drive Motor A1811' })
  await motorRow.locator('.col-base .esc-card').click()
  await popover.waitFor()
  await popover.locator('.buffer-row input').fill('10')
  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(400)
  await page.getByTestId('view-tabs').getByRole('button', { name: 'Cluster' }).click()
  await table.waitFor()
  const mixedRow = table.locator('tbody tr', { hasText: 'Boiler Electrical Velocity 4.5/11.2' })
  check('differing members show Mixed', (await mixedRow.textContent())?.includes('Mixed') === true, await mixedRow.textContent())

  check('phase B console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase C: removing a cluster's base clears its escalation levels ─────
// (Per-device editing already did this; the group/bulk patch path did not.)
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const saves = []
  const recipients = ['vijay@iosense.io']
  const policy = {
    enabled: true,
    base: { occValue: 180, time: 30, timeFormat: 'minute', recipients },
    escalations: [
      { occValue: 360, time: 1, timeFormat: 'hour', recipients },
      { occValue: 720, time: 2, timeFormat: 'hour', recipients },
    ],
  }
  await stubPlatform(page, {
    // The two Electrical motors form one cluster with an identical policy.
    alertConfig: {
      version: 1,
      devices: { FLVM_A1811: { velocity: policy }, FLVM_A1813: { velocity: policy } },
    },
    onSave: (body) => saves.push(body),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(900)

  await page.getByTestId('view-tabs').getByRole('button', { name: 'Cluster' }).click()
  const table = page.getByTestId('grouped-table')
  await table.waitFor()
  const cluster = table.locator('tbody tr', { hasText: 'Boiler Electrical Velocity 4.5/11.2' })
  const before = await cluster.textContent()
  check(
    'cluster shows the base and both levels',
    before?.includes('30min') === true && before?.includes('1hr') === true && before?.includes('2hr') === true,
    before,
  )

  // Remove the cluster's base.
  await cluster.locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  await popover.getByRole('button', { name: 'Remove' }).click()
  await page.waitForTimeout(1400)

  const devices = saves.at(-1)?.config?.cbmAlerts?.devices
  const members = ['FLVM_A1811', 'FLVM_A1813']
  check(
    'base removed on every cluster member',
    members.every((id) => devices?.[id]?.velocity?.base == null),
    devices,
  )
  check(
    'escalation levels cleared with it on every member',
    members.every((id) => (devices?.[id]?.velocity?.escalations ?? []).length === 0),
    members.map((id) => devices?.[id]?.velocity?.escalations),
  )
  const after = await cluster.textContent()
  check(
    'cluster row falls back to + Configure everywhere',
    !after?.includes('30min') && !after?.includes('1hr') && !after?.includes('2hr'),
    after,
  )
  check('phase C console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase D: per-COLUMN consensus on a mixed cluster ────────────────────
// Members differing on ONE column must not blank out the others, and a
// write must overwrite every member (already-matching ones included).
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const saves = []
  const recipients = ['vijay@iosense.io']
  const base = { occValue: 180, time: 30, timeFormat: 'minute', recipients }
  await stubPlatform(page, {
    alertConfig: {
      version: 1,
      devices: {
        // Same base on both, ONE enabled, and different level 1s.
        FLVM_A1811: {
          velocity: {
            enabled: true,
            base,
            escalations: [{ occValue: 360, time: 1, timeFormat: 'hour', recipients }],
          },
        },
        FLVM_A1813: {
          velocity: {
            enabled: false,
            base,
            escalations: [{ occValue: 720, time: 2, timeFormat: 'hour', recipients }],
          },
        },
      },
    },
    onSave: (body) => saves.push(body),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(900)
  await page.getByTestId('view-tabs').getByRole('button', { name: 'Cluster' }).click()
  const table = page.getByTestId('grouped-table')
  await table.waitFor()
  const cluster = table.locator('tbody tr', { hasText: 'Boiler Electrical Velocity 4.5/11.2' })

  const statusText = await cluster.locator('.status-text').textContent()
  const baseText = await cluster.locator('.col-base .esc-card').textContent()
  const levelText = await cluster.locator('.col-escalation .esc-card').first().textContent()
  check('status column reads Mixed (one member disabled)', statusText?.includes('Mixed') === true, statusText)
  check('base column still shows the shared value, not Mixed', baseText?.includes('30min') === true, baseText)
  check('level 1 column reads Mixed (members differ)', levelText?.includes('Mixed') === true, levelText)

  // Enabling a Mixed cluster turns every member on — the already-enabled
  // one is simply left alone — and the row stops reading Mixed.
  await cluster.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(1400)
  const members = ['FLVM_A1811', 'FLVM_A1813']
  const devicesAfterEnable = saves.at(-1)?.config?.cbmAlerts?.devices
  check(
    'enable applied to every member',
    members.every((id) => devicesAfterEnable?.[id]?.velocity?.enabled === true),
    devicesAfterEnable,
  )
  check(
    'row now reads Enabled',
    (await cluster.locator('.status-text').textContent())?.includes('Enabled') === true,
    await cluster.locator('.status-text').textContent(),
  )
  check(
    'the still-differing level stays Mixed',
    (await cluster.locator('.col-escalation .esc-card').first().textContent())?.includes('Mixed') === true,
  )

  // Writing the Mixed level overwrites BOTH members and the cell shows it.
  await cluster.locator('.col-escalation .esc-card').first().click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  check('mixed level opens empty', (await popover.locator('.buffer-row input').inputValue()) === '')
  await popover.locator('.buffer-row input').fill('90')
  await popover.getByTestId('recipient-list').locator('.recipient-row', { hasText: 'Rahul Sharma' }).click()
  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(1400)

  const devicesAfterLevel = saves.at(-1)?.config?.cbmAlerts?.devices
  check(
    'level 1 overwritten on every member',
    members.every((id) => {
      const level = devicesAfterLevel?.[id]?.velocity?.escalations?.[0]
      return level?.time === 90 && level?.timeFormat === 'minute'
    }),
    members.map((id) => devicesAfterLevel?.[id]?.velocity?.escalations?.[0]),
  )
  const levelAfter = await cluster.locator('.col-escalation .esc-card').first().textContent()
  check('cluster row shows the written value', levelAfter?.includes('90min') === true, levelAfter)
  check('phase D console clean', errors.length === 0, errors)
  await page.close()
}

await browser.close()
