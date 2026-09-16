/**
 * ENMS category auto-creation: an account with NO event categories gets the
 * ones its policies need created at sync time (POST /account/event), and the
 * triggers then carry the new ids in eventTags — no manual ENMS setup.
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
        escalations: [],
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

// The velocity policy needs Warning + Critical → exactly two creations.
const names = counters.eventCreates.map((b) => b?.name).sort()
check(
  'both missing velocity categories are created',
  JSON.stringify(names) === JSON.stringify(['Velocity Critical', 'Velocity Warning']),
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
await browser.close()
