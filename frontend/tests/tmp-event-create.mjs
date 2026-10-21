/**
 * ENMS category auto-creation: an account with NO event categories gets the
 * ones its policies need created at sync time (POST /account/event), and the
 * triggers then carry the new ids in eventTags — no manual ENMS setup. A
 * policy with an escalation level also gets its "1st Escalation" category.
 */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const recipients = ['vijay@iosense.io']
const alertConfig = {
  version: 1,
  devices: {
    FLVM_A1810: {
      velocity: {
        enabled: true,
        base: { time: 30, timeFormat: 'minute', recipients },
        escalations: [{ time: 60, timeFormat: 'minute', recipients }],
      },
    },
  },
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = trackErrors(page)
const writes = []
const counters = await stubPlatform(page, {
  alertConfig,
  eventCategories: [], // fresh account: no ENMS categories at all
  onTriggerWrite: (w) => {
    if (w.body && !w.rejected) writes.push(w)
  },
})
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
await page.waitForTimeout(800)
await page.locator('.sync-status-button').click()
await page.waitForTimeout(3500)

// The velocity policy needs Warning + Critical, and its one level needs
// "1st Escalation" → exactly three creations (no 2nd/3rd without those levels).
const names = counters.eventCreates.map((b) => b?.name).sort()
check(
  'missing velocity categories and the 1st Escalation category are created',
  JSON.stringify(names) === JSON.stringify(['1st Escalation', 'Velocity Critical', 'Velocity Warning']),
  JSON.stringify(names),
)

const byName = (n) => counters.eventCreates.find((b) => b?.name === n)
check(
  'warning category uses the warning colour',
  byName('Velocity Warning')?.color === '#D97008',
  JSON.stringify(byName('Velocity Warning')),
)
check(
  'critical category uses the red colour',
  byName('Velocity Critical')?.color === '#E34935',
  JSON.stringify(byName('Velocity Critical')),
)
check(
  'escalation category uses the neutral escalation colour',
  byName('1st Escalation')?.color === '#2563EB',
  JSON.stringify(byName('1st Escalation')),
)
check(
  'category body carries icon, shape and a numeric uid',
  counters.eventCreates.every(
    (b) =>
      b?.icon === 'warning' &&
      b?.iconType === 'outlined' &&
      b?.shape === 'circle' &&
      typeof b?.uid === 'number' &&
      typeof b?.img === 'string' &&
      b?.description === b?.name,
  ),
  JSON.stringify(counters.eventCreates[0]),
)
check(
  'uids are unique across the batch',
  new Set(counters.eventCreates.map((b) => b?.uid)).size === counters.eventCreates.length,
)

// The freshly-created ids must land in the trigger payloads.
const posts = writes.filter((w) => w.body?.eventTags)
check('triggers were written', posts.length > 0, String(writes.length))
check(
  'trigger eventTags carry the created ids (never empty)',
  posts.every((w) => w.body.eventTags.length === 1 && String(w.body.eventTags[0]).startsWith('ev-created-')),
  JSON.stringify(posts.map((w) => w.body.eventTags)),
)
const escalationId = counters.eventCreates.length > 0 ? `ev-created-${counters.eventCreates.findIndex((b) => b?.name === '1st Escalation') + 1}` : null
check(
  'escalation entries carry the sensor tag plus the created 1st Escalation id',
  posts.every((w) => {
    const tags = w.body.escalationMatrix?.[0]?.eventTags
    return Array.isArray(tags) && tags.length === 2 && tags[0] === w.body.eventTags[0] && tags[1] === escalationId
  }),
  JSON.stringify(posts.map((w) => w.body.escalationMatrix?.[0]?.eventTags)),
)

// Second pass: a config edit re-runs the reconcile; everything exists now,
// so no further creations. (The sync button is gone once synced — trigger
// the next pass through a save instead.)
const createdBefore = counters.eventCreates.length
// DOM-level click: the sticky-table switch confuses actionability checks.
await page
  .locator('tbody tr', { hasText: 'Cooling Fan A1810' })
  .locator('.status-cell input')
  .evaluate((el) => el.click())
await page.waitForTimeout(2500)
check(
  'no duplicate categories on a later sync',
  counters.eventCreates.length === createdBefore,
  `before=${createdBefore} after=${counters.eventCreates.length}`,
)

check('console clean', errors.length === 0, JSON.stringify(errors))
await page.close()

// A policy WITHOUT levels never creates escalation categories.
{
  const page2 = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors2 = trackErrors(page2)
  const counters2 = await stubPlatform(page2, {
    alertConfig: {
      version: 1,
      devices: { FLVM_A1811: { velocity: { enabled: true, base: { time: 30, timeFormat: 'minute', recipients }, escalations: [] } } },
    },
    eventCategories: [],
  })
  await page2.goto(`${BASE_URL}/?token=one-time`)
  await page2.getByTestId('inventory-table').waitFor({ timeout: 15000 })
  await page2.waitForTimeout(800)
  await page2.locator('.sync-status-button').click()
  await page2.waitForTimeout(3500)
  const names2 = counters2.eventCreates.map((b) => b?.name).sort()
  check(
    'no escalation category without an escalation level',
    JSON.stringify(names2) === JSON.stringify(['Velocity Critical', 'Velocity Warning']),
    JSON.stringify(names2),
  )
  check('phase 2 console clean', errors2.length === 0, JSON.stringify(errors2))
  await page2.close()
}
await browser.close()
