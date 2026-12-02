/**
 * Contact groups (tabbed recipient picker + payload resolution) and the
 * Cluster view basics (auto-formed group rows, members drawer, policy
 * writes landing in the CLUSTER config — never in member device entries).
 * Deep cluster sync behaviour lives in tmp-clusters.mjs.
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

// ─── Phase B: cluster view basics ────────────────────────────────────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const saves = []
  const counters = await stubPlatform(page, {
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
  const table = page.getByTestId('cluster-table')
  await table.waitFor()
  const text = await table.textContent()
  check(
    'clusters named {Area} {Type} {Sensor} {w}/{c}',
    text?.includes('Boiler Electrical Velocity 4.5/11.2') === true &&
      text?.includes('Boiler Mechanical Velocity 7.1/11.2') === true &&
      text?.includes('Boiler Mechanical Velocity 4.5/11.2') === true,
    text,
  )

  const electrical = table.locator('tbody tr', { hasText: 'Boiler Electrical Velocity 4.5/11.2' })
  check(
    'member counts shown',
    (await electrical.textContent())?.includes('2 devices') === true,
    await electrical.textContent(),
  )

  // Clicking the cluster NAME opens the members drawer.
  await electrical.locator('.device-name').click()
  const members = page.getByTestId('cluster-members')
  await members.waitFor()
  const memberText = await members.textContent()
  check(
    'members drawer lists the member devices with ids and channels',
    memberText?.includes('Drive Motor A1811') === true &&
      memberText?.includes('FLVM_A1813') === true &&
      memberText?.includes('D35') === true,
    memberText,
  )
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)

  // Configure the cluster's base → lands in the CLUSTERS doc, never in
  // member device entries, and creates NO per-device triggers.
  await electrical.locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  check('popover addresses the cluster', (await popover.textContent())?.includes('2 devices') === true)
  await popover
    .getByTestId('recipient-list')
    .locator('.recipient-row', { hasText: 'Vijay Chintala' })
    .click()
  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(1400)
  const entries = counters.lastClusters?.entries ?? {}
  const entryKey = Object.keys(entries).find((k) => k.startsWith('Boiler|Electrical|velocity|4.5'))
  check(
    'cluster base saved under the group key in the clusters doc',
    entryKey != null &&
      entries[entryKey]?.policy?.base?.recipients?.includes('vijay@iosense.io') === true,
    Object.keys(entries),
  )
  const deviceWrites = saves.filter((b) => b.configType === 'AISDK_CBM_ALERTS')
  const touchedMembers = deviceWrites.some((b) => {
    const devices = b.config?.cbmAlerts?.devices ?? {}
    return devices.FLVM_A1811?.velocity?.base != null || devices.FLVM_A1813?.velocity?.base != null
  })
  check('member device entries untouched by the cluster edit', touchedMembers === false)

  // Enable the cluster → ONE platform cluster + 2 alert definitions, and
  // zero per-device notifexp creates.
  writes.length = 0
  await electrical.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2800)
  check(
    'enable creates 1 platform cluster + 2 cluster alerts',
    counters.clusterCreates === 1 && counters.clusterAlertCreates === 2,
    { clusters: counters.clusterCreates, alerts: counters.clusterAlertCreates },
  )
  check(
    'fan-out = members × channels per severity (2 × 1 × 2)',
    counters.fanOutTotal === 4,
    counters.fanOutTotal,
  )
  check(
    'no per-device triggers created',
    writes.filter((w) => w.method === 'POST').length === 0,
    writes.map((w) => w.method),
  )

  // Device tab: members are badged and their policy cells lock.
  await page.getByTestId('view-tabs').getByRole('button', { name: 'Device' }).click()
  await page.getByTestId('inventory-table').waitFor()
  const motorRow = page.locator('tbody tr', { hasText: 'Drive Motor A1811' })
  check('member row shows the cluster badge', await motorRow.getByTestId('cluster-badge').isVisible())
  const baseDisabled = await motorRow.locator('.col-base .esc-card').isDisabled()
  const switchDisabled = await motorRow.locator('.status-cell input').isDisabled()
  check('member policy cells are locked', baseDisabled === true && switchDisabled === true, {
    baseDisabled,
    switchDisabled,
  })
  const fanRow = page.locator('tbody tr', { hasText: 'Cooling Fan A1810' })
  check(
    'non-member rows stay editable',
    (await fanRow.locator('.col-base .esc-card').isDisabled()) === false,
  )

  check('phase B console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase C: group-level channel picker (mail / SMS for all members) ───
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const saves = []
  await stubPlatform(page, {
    // One group mixing reaches: Vijay (email + mobile), Sandeep (SMS-only).
    contactGroups: [
      {
        _id: 'g9',
        title: 'Field Crew',
        star: false,
        contacts: [
          {
            _id: 'c2',
            name: { first: 'Vijay', last: 'Chintala' },
            emails: ['vijay@iosense.io'],
            mobiles: [{ _id: 'm-1', number: '+919876500002', e164Number: '+919876500002' }],
          },
          {
            _id: 'c4',
            name: { first: 'Sandeep', last: 'Rao' },
            emails: [],
            mobiles: [{ _id: 'm-4', number: '+919876500004', e164Number: '+919876500004' }],
          },
        ],
      },
    ],
    onSave: (body) => saves.push(body),
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(800)

  const row = page.locator('tbody tr', { hasText: 'Cooling Fan A1810' })
  await row.locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  await popover.getByTestId('picker-tabs').getByRole('tab', { name: 'Groups' }).click()
  const groupList = popover.getByTestId('group-list')
  await groupList.waitFor()
  const groupRow = groupList.locator('.recipient-row', { hasText: 'Field Crew' })

  check(
    'no channel picker on an unselected group row',
    (await groupRow.getByTestId('group-channel-picker').count()) === 0,
  )
  await groupRow.click()
  const picker = groupRow.getByTestId('group-channel-picker')
  await picker.waitFor()
  const mailBtn = picker.locator('[data-channel="email"]')
  const smsBtn = picker.locator('[data-channel="sms"]')
  check(
    'selected group row shows both channel buttons',
    (await mailBtn.count()) === 1 && (await smsBtn.count()) === 1,
  )
  check(
    'initial state: mail on (default), SMS off (Vijay is mail-only so far)',
    (await mailBtn.getAttribute('aria-pressed')) === 'true' &&
      (await smsBtn.getAttribute('aria-pressed')) === 'false',
  )

  // SMS on for the whole group → Vijay goes both, Sandeep stays SMS.
  await smsBtn.click()
  check('SMS lights up for the group', (await smsBtn.getAttribute('aria-pressed')) === 'true')
  check('group stays selected after a channel click', (await groupRow.locator('input').evaluate((el) => el.checked)) === true)
  // Mail off for the whole group → everyone is SMS-only now.
  await mailBtn.click()
  check('mail off for the group', (await mailBtn.getAttribute('aria-pressed')) === 'false')

  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(1400)
  const entry = saves.at(-1)?.config?.cbmAlerts?.devices?.FLVM_A1810?.velocity
  check(
    'saved channel map carries SMS for the mail-capable member',
    entry?.channels?.['vijay@iosense.io'] === 'sms',
    entry?.channels,
  )

  // Enable → the trigger payload prunes emails for the SMS-routed members.
  await row.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2600)
  const post = writes.find((w) => w.method === 'POST')
  const vijay = post?.body.selectedContacts?.find((c) => c.name?.includes('Vijay'))
  check(
    'payload routes the group member by SMS only (emails pruned)',
    vijay != null && vijay.emails.length === 0 && vijay.mobiles.length > 0,
    vijay,
  )
  check('phase C console clean', errors.length === 0, errors)
  await page.close()
}

await browser.close()
