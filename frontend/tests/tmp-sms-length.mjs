/**
 * SMS-safe trigger text: every title and message the app sends — the base
 * and every escalation entry — fits the SMS template's 30-character
 * variables, across all four sensors and a fractional-hour level. Text that
 * cannot fit (a devID longer than 11 characters) is still sent and reported
 * as a sync warning rather than truncated.
 */
import { chromium } from 'playwright'
import { makeDevice, stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5174'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const SMS_MAX = 30
const REJECTED_CHARS = /[—–/²°]/

/** 30min base + 1.5hr level (= 3 base repeats, so the level is emitted). */
const policy = () => ({
  enabled: true,
  base: { time: 30, timeFormat: 'minute', recipients: ['devi@iosense.io'] },
  escalations: [{ time: 1.5, timeFormat: 'hour', recipients: ['vijay@iosense.io'] }],
})
const sensors = (...pairs) => pairs.map(([sensorId, sensorName]) => ({ sensorId, sensorName }))

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
const errors = trackErrors(page)
const writes = []
await stubPlatform(page, {
  alertConfig: {
    version: 1,
    devices: {
      FLVM_A2205: { velocity: policy(), acceleration: policy(), noise: policy(), temperature: policy() },
      FLVM_A2205XY: { velocity: policy() },
    },
  },
  // A float override must not eat the budget: rounded in text only.
  limitsConfig: { FLVM_A2205: { noise: { warning: 90.4999999, critical: 120 } } },
  extraChildren: [
    {
      ...makeDevice('FLVM_A2205', 'SMS Pump'),
      sensors: sensors(
        ['D35', 'Vertical RMS Velocity'],
        ['D131', 'Axial RMS Velocity'],
        ['D39', 'Acceleration'],
        ['D136', 'Noise'],
        ['D127', 'Temperature'],
      ),
      unitSelected: { D39: 'm/s²' },
    },
    // 12-char devID: "Velocity Warn FLVM_A2205XY D131" is 31 characters.
    { ...makeDevice('FLVM_A2205XY', 'Long Id Pump'), sensors: sensors(['D131', 'Axial RMS Velocity']) },
  ],
  onTriggerWrite: (w) => writes.push(w),
})
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
await page.waitForTimeout(1500)
await page.locator('.sync-status-button').first().click()
const header = page.locator('.page-header-actions')
await header
  .locator('text=/Triggers synced|trigger updates? failed|Sync paused|Trigger sync failed/')
  .waitFor({ timeout: 60000 })
const headerText = (await header.textContent()) ?? ''

const posts = writes.filter((w) => w.method === 'POST' && w.body && !w.rejected)
const byTitle = (title) => posts.find((w) => w.body.title === title)?.body
check(
  '12 triggers created (5 channels × 2 severities + long-id device × 2)',
  posts.length === 12,
  posts.map((w) => w.body.title),
)
check('no create was rejected by the engine', writes.every((w) => !w.rejected), writes.filter((w) => w.rejected))

// --- Every delivered text, base and matrix, against the SMS budget.
const texts = []
for (const w of posts) {
  texts.push({ device: w.body.devID, field: 'title', text: w.body.title })
  texts.push({ device: w.body.devID, field: 'message', text: w.body.message })
  for (const e of w.body.escalationMatrix ?? []) {
    texts.push({ device: w.body.devID, field: `level ${e.level} title`, text: e.title })
    texts.push({ device: w.body.devID, field: `level ${e.level} message`, text: e.message })
  }
}
const inBudget = texts.filter((t) => t.device === 'FLVM_A2205')
const over = texts.filter((t) => t.text.length > SMS_MAX)
check(
  'every text of the 10-char devID device fits 30 characters',
  inBudget.every((t) => t.text.length <= SMS_MAX),
  inBudget.filter((t) => t.text.length > SMS_MAX),
)
check(
  'every trigger carries its escalation entry (matrix emitted for the 1.5hr level)',
  posts.every((w) => w.body.escalationMatrix?.length === 1),
  posts.map((w) => w.body.escalationMatrix?.length),
)
check(
  'no engine-rejected character in any title/message',
  texts.every((t) => !REJECTED_CHARS.test(t.text)),
  texts.filter((t) => REJECTED_CHARS.test(t.text)),
)
check('titles are unique across all writes', new Set(posts.map((w) => w.body.title)).size === posts.length)

// --- Exact shapes per sensor.
const velocity = byTitle('Velocity Warn FLVM_A2205 D35')
check('velocity title: sensor Warn devID channel', velocity != null, posts.map((w) => w.body.title))
check('velocity message: limit + unit + duration', velocity?.message === 'Above 4.5 mm-s for 30min', velocity?.message)
const sibling = byTitle('Velocity Crit FLVM_A2205 D131')
check('sibling velocity channel gets its own title', sibling?.message === 'Above 11.2 mm-s for 30min', sibling?.message)
const accel = byTitle('Accel Warn FLVM_A2205 D39')
check('acceleration: Accel + m-s2 from unitSelected', accel?.message === 'Above 9.8 m-s2 for 30min', accel?.message)
const noise = byTitle('Noise Warn FLVM_A2205 D136')
check('noise: float override rounded in text only', noise?.message === 'Above 90.5 dB for 30min', noise?.message)
check('noise: rightExp keeps the exact override', noise?.rightExp === 90.4999999, noise?.rightExp)
const temp = byTitle('Temp Crit FLVM_A2205 D127')
check('temperature: Temp Crit + degC', temp?.message === 'Above 80 degC for 30min', temp?.message)
check('temperature: deviceData keeps the real unit', temp?.deviceData?.[0]?.unit === '°C', temp?.deviceData)
check(
  'description keeps the long form and the ownership marker',
  temp?.description?.includes('(FLVM_A2205/D127/critical)') === true &&
    /above the critical limit for more than 30 minutes/.test(temp?.description ?? ''),
  temp?.description,
)

// --- Escalation entries.
const tempLevel = temp?.escalationMatrix?.[0]
check('matrix title: Esc1 + sensor/severity/devID (channel dropped)', tempLevel?.title === 'Esc1 Temp Crit FLVM_A2205', tempLevel?.title)
check('matrix message carries the level duration in compact form', tempLevel?.message === 'Above 80 degC for 1.5hr', tempLevel?.message)
const noiseCritLevel = byTitle('Noise Crit FLVM_A2205 D136')?.escalationMatrix?.[0]
check('noise matrix message', noiseCritLevel?.message === 'Above 120 dB for 1.5hr', noiseCritLevel?.message)
check(
  'matrix condition: 1.5hr over a 30min base = 3 repeats',
  JSON.stringify(tempLevel?.condition) === JSON.stringify({ occValue: 3, timeFormat: 'hour', time: 1.5 }),
  tempLevel?.condition,
)

// --- Overflow: sent as composed, reported, never truncated.
const longId = posts.filter((w) => w.body.devID === 'FLVM_A2205XY')
check('long-id device still created both triggers', longId.length === 2, longId.map((w) => w.body.title))
check(
  'long-id titles are sent untruncated (31 chars)',
  longId.every((w) => w.body.title.length === 31 && w.body.title.endsWith('FLVM_A2205XY D131')),
  longId.map((w) => w.body.title),
)
check(
  'only the long-id device overflows: 2 base titles + 2 level titles',
  over.length === 4 && over.every((t) => t.device === 'FLVM_A2205XY' && t.field.endsWith('title')),
  over,
)
check('header counts the overflow warnings', /Triggers synced · 4 warnings/.test(headerText), headerText)
await page.getByTestId('sync-issues-toggle').click()
const panel = (await page.getByTestId('sync-issues-panel').textContent()) ?? ''
check(
  'warning names the device and the SMS limit',
  /Long Id Pump/.test(panel) && /title is 31 characters, over the SMS limit of 30/.test(panel),
  panel,
)
check('level title overflow reported too', /level 1 title is 31 characters/.test(panel), panel)

// --- Adoption parser accepts both title shapes; builder version bumped.
const parsed = await page.evaluate(() =>
  import('/src/services/triggers.ts').then((m) => ({
    version: m.TRIGGER_BUILDER_VERSION,
    max: m.SMS_FIELD_MAX,
    compact: m.parseManagedSlot({
      _id: 'a',
      title: 'Velocity Warn FLVM_A2205 D131',
      description: '',
      tags: ['hidden'],
      devID: 'FLVM_A2205',
    }),
    legacy: m.parseManagedSlot({
      _id: 'b',
      title: 'Velocity (Warning) [FLVM_A2205]',
      description: '',
      tags: ['hidden'],
      devID: 'FLVM_A2205',
      deviceData: [{ sensorId: 'D35' }],
    }),
  })),
)
check('TRIGGER_BUILDER_VERSION is 18', parsed.version === 18, parsed.version)
check('SMS_FIELD_MAX is 30', parsed.max === 30, parsed.max)
check(
  'parser: current title shape → slot',
  parsed.compact?.devID === 'FLVM_A2205' &&
    parsed.compact?.channel === 'D131' &&
    parsed.compact?.severity === 'warning' &&
    parsed.compact?.sensor === 'velocity',
  parsed.compact,
)
check(
  'parser: legacy title shape → slot',
  parsed.legacy?.devID === 'FLVM_A2205' && parsed.legacy?.channel === 'D35' && parsed.legacy?.severity === 'warning',
  parsed.legacy,
)

check('console clean', errors.length === 0, errors)
await browser.close()
