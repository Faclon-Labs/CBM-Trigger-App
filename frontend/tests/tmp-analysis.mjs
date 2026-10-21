/**
 * Alert Analysis page: the ENMS event log over a fixed 7-day window →
 * Trigger Management KPI tiles with previous-window deltas, the ranked
 * "needs attention" table, top devices, deteriorating devices, the area ×
 * sensor heatmap (zero vs unavailable), time series, health lists, the
 * alert log with export, incident folding, and the jump into Trigger
 * Management.
 *
 * Time is frozen so the preset window is deterministic; the browser runs
 * in Asia/Calcutta so bucket keys are stable. Chart animation is off in
 * the app, so frozen time does not leave bars at zero height.
 */
import { chromium } from 'playwright'
import { makeEvent, stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5174'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const NOW = Date.parse('2026-10-16T10:00:00Z')
const recipients = ['devi@iosense.io']
const policy = (enabled = true) => ({
  enabled,
  base: { time: 30, timeFormat: 'minute', recipients },
  escalations: [],
})

// Current window: 2026-10-09T10:00Z → 2026-10-16T10:00Z. Previous: Oct 2 → Oct 9.
const eventLog = [
  // Cooling Fan A1810: three warnings, then two criticals → deteriorating + top offender.
  makeEvent({ devID: 'FLVM_A1810', at: '2026-10-12T08:00:00Z' }),
  makeEvent({ devID: 'FLVM_A1810', at: '2026-10-13T08:00:00Z' }),
  makeEvent({ devID: 'FLVM_A1810', at: '2026-10-14T08:00:00Z' }),
  makeEvent({ devID: 'FLVM_A1810', severity: 'critical', at: '2026-10-15T08:00:00Z' }),
  makeEvent({ devID: 'FLVM_A1810', severity: 'critical', at: '2026-10-15T12:00:00Z' }),
  // Drive Motor A1811: one unread acceleration warning; no policy → unmonitored.
  makeEvent({ devID: 'FLVM_A1811', sensor: 'acceleration', at: '2026-10-14T10:00:00Z', isRead: 'no' }),
  // Feed Pump A1812: a critical that escalated (both tags).
  makeEvent({ devID: 'FLVM_A1812', severity: 'critical', level: 1, at: '2026-10-15T20:00:00Z', message: 'Esc1 Velocity Crit FLVM_A1812' }),
  // Unknown device (not in the inventory), unread.
  makeEvent({ devID: 'FLVM_ZZZ', at: '2026-10-13T09:00:00Z', isRead: 'no' }),
  // Foreign platform event — none of our tags.
  makeEvent({ devID: 'FLVM_A1810', at: '2026-10-13T11:00:00Z', tags: ['foreign-tag'], message: 'Network out' }),
  // Previous window.
  makeEvent({ devID: 'FLVM_A1813', at: '2026-10-05T08:00:00Z' }),
  makeEvent({ devID: 'FLVM_A1810', severity: 'critical', at: '2026-10-06T08:00:00Z' }),
  // Outside both windows.
  makeEvent({ devID: 'FLVM_A1810', at: '2026-09-20T08:00:00Z' }),
]

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, timezoneId: 'Asia/Calcutta' })
const errors = trackErrors(page)
const counters = await stubPlatform(page, {
  alertConfig: {
    version: 1,
    devices: {
      FLVM_A1810: { velocity: policy() },
      FLVM_A1812: { velocity: policy() },
      FLVM_A1813: { velocity: policy() },
    },
  },
  eventLog,
})
await page.clock.setFixedTime(NOW)
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
await page.waitForTimeout(800)
check('no event-log request before the tab opens', counters.eventLogCalls === 0, counters.eventLogCalls)

// --- Open the tab.
await page.locator('.top-nav').getByText('Alert Analysis').click()
await page.getByTestId('analysis-page').waitFor({ timeout: 20000 })
const strip = page.getByTestId('analysis-kpis')
await strip.getByTestId('kpi-total-value').waitFor({ timeout: 20000 })
await page.waitForTimeout(1500)
check('trigger page stays mounted but hidden', (await page.getByTestId('inventory-table').count()) === 1 && !(await page.getByTestId('inventory-table').isVisible()))
check('one event-log range request (single page)', counters.eventLogCalls === 1, counters.eventLogCalls)
check(
  'range covers the window AND the previous window',
  counters.lastEventLogBody?.startTime === '2026-10-02T10:00:00.000Z' && counters.lastEventLogBody?.endTime === '2026-10-16T10:00:00.000Z',
  counters.lastEventLogBody,
)
check('timezone sent with the range', counters.lastEventLogBody?.timezone === 'Asia/Calcutta', counters.lastEventLogBody?.timezone)

// --- Header and chrome.
check('header is the Trigger Management header band', (await page.locator('.analysis-page .page-header .page-title').textContent()) === 'CBM Alert Analysis' && (await page.locator('.analysis-page .page-header-actions').count()) === 1)
check('header subtitle is the brief copy', /find the devices that need maintenance first/.test((await page.locator('.analysis-page .page-subtitle').textContent()) ?? ''))
check('7-day preset selected by default', (await page.getByTestId('analysis-range-select').locator('input').inputValue()) === 'Last 7 days', await page.getByTestId('analysis-range-select').locator('input').inputValue())
check('range line shows the window and the last update time', /Oct 09, 2026 – Oct 16, 2026 · Last updated/.test((await page.getByTestId('analysis-range').textContent()) ?? ''), await page.getByTestId('analysis-range').textContent())
const rangeLine = (await page.getByTestId('analysis-range').textContent()) ?? ''
check('range line reports the other event and the unknown device', /1 other platform event/.test(rangeLine) && /1 unknown device/.test(rangeLine), rangeLine)

// --- Metric strip (scoped: the hidden trigger page keeps its own tiles).
const kpi = async (key) => (await strip.getByTestId(`kpi-${key}-value`).textContent())?.trim()
const note = async (key) => (await strip.getByTestId(`kpi-${key}`).locator('.kpi-metric-scope').textContent())?.trim()
check('incidents 8 (foreign event excluded)', (await kpi('total')) === '8', await kpi('total'))
check('incident delta 2 → 8 = +300%, arrow marks the unfavourable direction', (await note('total')) === '↑ 300% vs previous 7 days', await note('total'))
check('more incidents than before reads red', (await strip.getByTestId('kpi-total').locator('.kpi-note-up').count()) === 1)
check('critical 3 (1 → 3 = +200%)', (await kpi('critical')) === '3' && (await note('critical')) === '↑ 200% vs previous 7 days', [await kpi('critical'), await note('critical')])
check('warning 5 (1 → 5 = +400%)', (await kpi('warning')) === '5' && (await note('warning')) === '↑ 400% vs previous 7 days', [await kpi('warning'), await note('warning')])
check('escalated 1', (await kpi('escalated')) === '1', await kpi('escalated'))
check('unacknowledged 2 of 8', (await kpi('unread')) === '2' && (await note('unread')) === 'of 8 incidents', [await kpi('unread'), await note('unread')])
check('coverage 75% (3 of 4 devices)', (await kpi('coverage')) === '75%' && /3 of 4 devices/.test(await note('coverage')), [await kpi('coverage'), await note('coverage')])
check('strip footnote defines incidents and names the comparison period', /base alert plus its escalations/.test((await page.getByTestId('metric-footnote').textContent()) ?? '') && /compare with the previous 7 days/.test((await page.getByTestId('metric-footnote').textContent()) ?? ''))
check('critical value is the only red number', (await strip.locator('.kpi-number-red').count()) === 1)
check('KPI strip = six Trigger Management tiles, one per tone, with icons', (await strip.locator('.kpi-strip .fds-card').count()) === 6 && (await strip.locator('.kpi-icon').count()) === 6 && (await strip.locator('.kpi-metric-blue, .kpi-metric-red, .kpi-metric-amber, .kpi-metric-violet, .kpi-metric-gray, .kpi-metric-green').count()) === 6)
check('KPI tiles are not buttons (charts and tiles never filter)', (await strip.locator('button').count()) === 0)
check('no tinted analysis shell — same white page as Trigger Management', (await page.locator('.app-shell--analysis').count()) === 0)
const pageBg = await page.evaluate(() => getComputedStyle(document.querySelector('.app-shell')).backgroundColor + '|' + getComputedStyle(document.body).backgroundColor)
check('page background is the surface token', /rgb\(255, 255, 255\)|rgba\(0, 0, 0, 0\)/.test(pageBg.split('|')[0]) && pageBg.split('|')[1] === 'rgb(255, 255, 255)', pageBg)

// --- Needs attention.
const attentionRows = page.getByTestId('attention-row')
const attentionNames = await attentionRows.locator('.attention-device-name').allTextContents()
check('needs attention ranks Cooling Fan, Feed Pump, Drive Motor, unknown device', attentionNames.join('|') === 'Cooling Fan A1810|Feed Pump A1812|Drive Motor A1811|FLVM_ZZZ', attentionNames)
const tiers = await attentionRows.evaluateAll((rows) => rows.map((r) => r.dataset.tier))
check('tiers: two Act now, two Watch', tiers.join('|') === 'act|act|watch|watch', tiers)
check('tier legend counts', /Act now\s*2/.test((await page.getByTestId('tier-count-act').textContent()) ?? '') && /Watch\s*2/.test((await page.getByTestId('tier-count-watch').textContent()) ?? ''))
const firstWhy = (await attentionRows.first().textContent()) ?? ''
check('Cooling Fan: critical + warning → critical reasons, inspection action', /Warning → critical/.test(firstWhy) && /bring the inspection forward/.test(firstWhy), firstWhy)
const pumpRow = (await attentionRows.nth(1).textContent()) ?? ''
check('Feed Pump: escalated reason and a velocity check action', /Escalated L1/.test(pumpRow) && /balance, alignment, looseness/.test(pumpRow), pumpRow)
check('unknown device asks to be mapped', /map it/.test((await attentionRows.nth(3).textContent()) ?? ''))
check('unknown device has no Trigger Management link', (await attentionRows.nth(3).getByTestId('attention-open').count()) === 0)
const attentionBox = await page.getByTestId('attention-scroll').evaluate((el) => {
  const th = el.querySelector('thead th')
  return { maxHeight: getComputedStyle(el).maxHeight, overflowY: getComputedStyle(el).overflowY, sticky: getComputedStyle(th).position }
})
check('attention table has a fixed height and scrolls its rows under a sticky header', attentionBox.maxHeight === '552px' && attentionBox.overflowY === 'auto' && attentionBox.sticky === 'sticky', attentionBox)
check('every device is in the table (no "show all" toggle)', (await page.getByTestId('attention-toggle').count()) === 0 && (await attentionRows.count()) === 4)
check('attention table uses the Trigger Management header treatment', (await page.getByTestId('attention-table').locator('thead th').first().evaluate((th) => getComputedStyle(th).textTransform)) === 'uppercase')

// --- Charts rendered (bare, inside cards).
const roots = await page.locator('.analysis-page .highcharts-root').count()
check('six Highcharts canvases rendered', roots === 6, roots)
check('every widget is a card', (await page.locator('.analysis-page .an-card').count()) >= 8, await page.locator('.analysis-page .an-card').count())
check('no SDK chart card chrome on the page', (await page.locator('.analysis-page .fds-chart').count()) === 0)
const barFills = await page.getByTestId('chart-over-time').locator('.highcharts-series .highcharts-point').evaluateAll((points) => points.map((p) => p.getAttribute('fill')))
check('columns are painted with concrete colours (no unresolved CSS variables)', barFills.length > 0 && barFills.every((f) => f && !f.startsWith('var(')), barFills.slice(0, 3))
const offenderLabels = await page.getByTestId('chart-offenders').locator('.highcharts-xaxis-labels :is(text, span)').allTextContents()
check(
  'top offenders ordered by total, then critical',
  offenderLabels.slice(0, 4).join('|') === 'Cooling Fan A1810|Feed Pump A1812|Drive Motor A1811|FLVM_ZZZ',
  offenderLabels,
)
const dayLabels = await page.getByTestId('chart-over-time').locator('.highcharts-xaxis-labels :is(text, span)').allTextContents()
check('daily series spans every day of the window (8 buckets, 9 Oct first)', dayLabels.length === 8 && dayLabels[0] === '9 Oct' && dayLabels.at(-1) === '16 Oct', dayLabels)
const shareList = (await page.getByTestId('sensor-share-list').textContent()) ?? ''
check('sensor share list carries percentages and counts', /Velocity87\.5%7/.test(shareList.replace(/\s+/g, '')) && /Noise0%0/.test(shareList.replace(/\s+/g, '')), shareList)
const sensorFills = await page.getByTestId('chart-sensor').locator('.highcharts-point').evaluateAll((ps) => ps.map((p) => p.getAttribute('fill')))
const severityFills = await page.getByTestId('chart-over-time').locator('.highcharts-series .highcharts-point').evaluateAll((ps) => [...new Set(ps.map((p) => p.getAttribute('fill')))])
check('sensor colours never reuse the severity colours', sensorFills.length > 0 && sensorFills.every((f) => !severityFills.includes(f)), [sensorFills, severityFills])

// --- Heatmap: zero vs unavailable (read off the Highcharts instance).
const heatPoints = await page.evaluate(() => {
  const host = document.querySelector('[data-testid="chart-heat"]')
  const chart = window._Highcharts.charts.find((c) => c && host.contains(c.container))
  return chart.series[0].points.map((p) => ({ area: p.options.custom.area, sensor: p.options.custom.sensor, value: p.value, critical: p.options.custom.critical }))
})
check(
  'heat: known area has 6 velocity incidents, Unknown bucket 1',
  heatPoints.some((p) => p.sensor === 'velocity' && p.area !== 'Unknown' && p.value === 6) && heatPoints.some((p) => p.sensor === 'velocity' && p.area === 'Unknown' && p.value === 1),
  heatPoints,
)
check('heat: one acceleration incident', heatPoints.some((p) => p.sensor === 'acceleration' && p.value === 1), heatPoints)
const unavailable = heatPoints.filter((p) => p.value === null)
const heatLabels = await page.getByTestId('chart-heat').locator('.highcharts-data-label').allTextContents()
check('heat: sensors no device carries are null (—), not zero', unavailable.length >= 2 && heatLabels.filter((t) => t.trim() === '—').length === unavailable.length, [unavailable.length, heatLabels])
check('heat: a cell with critical incidents carries the red outline', await page.getByTestId('chart-heat').locator('.highcharts-point').evaluateAll((ps) => ps.some((p) => (p.getAttribute('stroke') ?? '').startsWith('rgb(208'))))
check('heat card note explains the outline and the dash', /red outline = includes critical/.test((await page.getByTestId('chart-heat').textContent()) ?? '') && /— = sensor not fitted/.test((await page.getByTestId('chart-heat').textContent()) ?? ''))

// --- Lists.
const deteriorating = (await page.getByTestId('deteriorating-list').textContent()) ?? ''
check('deteriorating names Cooling Fan A1810 on Velocity with day+time progression', /Cooling Fan A1810/.test(deteriorating) && /Velocity · warning [^→]*12[^→]* → critical [^→]*15/.test(deteriorating), deteriorating)
check('healthy = CCPH Press Motor NDE only', ((await page.getByTestId('healthy-list').textContent()) ?? '').trim() === 'CCPH Press Motor NDE', await page.getByTestId('healthy-list').textContent())
check('unmonitored = Drive Motor A1811', ((await page.getByTestId('unmonitored-list').textContent()) ?? '').trim() === 'Drive Motor A1811', await page.getByTestId('unmonitored-list').textContent())

// --- Alerts table.
const rowCount = await page.getByTestId('alert-row').count()
check('alerts table lists 9 rows (8 alerts + 1 other), newest first', rowCount === 9, rowCount)
const firstRow = (await page.getByTestId('alert-row').first().textContent()) ?? ''
check('newest row is the escalated Feed Pump critical', /Feed Pump A1812/.test(firstRow) && /L1/.test(firstRow), firstRow)
check('result line counts entries and separates the other platform event', /Showing 1–9 of 9 entries \(8 incidents, 1 other platform event\)/.test((await page.getByTestId('alerts-count').textContent()) ?? ''), await page.getByTestId('alerts-count').textContent())
await page.getByTestId('alert-row').filter({ hasText: 'FLVM_ZZZ' }).locator('.alerts-col-open button').click()
await page.waitForTimeout(200)
check('unknown device row menu offers details only (no Trigger Management policy to open)', (await page.getByRole('menuitem').allTextContents()).join('|') === 'View details')
await page.keyboard.press('Escape')
await page.waitForTimeout(200)
await page.getByTestId('alert-row').filter({ hasText: 'Cooling Fan A1810' }).first().locator('.alerts-col-open button').click()
await page.waitForTimeout(200)
check('known device row menu offers details and Trigger Management', (await page.getByRole('menuitem').allTextContents()).join('|') === 'View details|Open in Trigger Management')
await page.keyboard.press('Escape')
await page.waitForTimeout(200)
check('acknowledge controls hidden while the endpoint is unknown', (await page.getByTestId('acknowledge-selected').count()) === 0)
check('alert log headers use the Trigger Management uppercase treatment', (await page.locator('.alerts-table thead th').evaluateAll((ths) => ths.map((t) => getComputedStyle(t).textTransform))).every((v) => v === 'uppercase'))

// --- Pure helper: hourly buckets for a 24h window.
const buckets = await page.evaluate(() => {
  const now = Date.parse('2026-10-16T10:00:00Z')
  const r = window.__cbmAnalytics.windowBuckets({ start: now - 24 * 3_600_000, end: now }, 'Asia/Calcutta')
  return { granularity: r.granularity, n: r.buckets.length, first: r.buckets[0]?.label }
})
check('24h window buckets hourly (25 hour keys from 15:00 IST)', buckets.granularity === 'hour' && buckets.n === 25 && buckets.first === '15:00', buckets)

// --- Pure helper: escalations fold into their base alert.
const folded = await page.evaluate(() => {
  const ev = (id, at, level, extra = {}) => ({ id, devID: 'D1', message: '', at, dateKey: '', hourKey: '', hour: 0, kind: 'alert', sensor: 'velocity', severity: 'critical', level, isRead: true, durationMs: 1800000, ...extra })
  const list = window.__cbmAnalytics.buildIncidents([
    ev('b1', 1000, 0),
    ev('e1', 2000, 1, { isRead: false }),
    ev('e2', 3000, 2),
    ev('w1', 2500, 0, { severity: 'warning' }),
    ev('orphan', 500, 1, { devID: 'D2' }),
  ])
  return list.map((i) => ({ id: i.id, level: i.level, n: i.notifications, read: i.isRead, last: i.lastAt }))
})
check(
  'base + Esc1 + Esc2 = one incident at level 2 with 3 notifications, unread if any notification is',
  folded.length === 3 && folded.some((i) => i.id === 'b1' && i.level === 2 && i.n === 3 && i.read === false && i.last === 3000),
  folded,
)
check('another severity stays its own incident; an escalation without a base stands alone', folded.some((i) => i.id === 'w1' && i.level === 0) && folded.some((i) => i.id === 'orphan' && i.level === 1), folded)

// --- Filters narrow everything.
// The SDK dropdown dismisses on any outside scroll event, so the scroll back
// up from the table must settle before the select is clicked.
const sensorSelect = page.locator('.analysis-filters').getByRole('combobox', { name: 'Sensor' })
await sensorSelect.scrollIntoViewIfNeeded()
await page.waitForTimeout(250)
await sensorSelect.click()
await page.waitForTimeout(300)
await page.locator('.fds-select-input__popover').getByText('Acceleration', { exact: true }).click()
await page.waitForTimeout(400)
check('sensor filter → 1 alert, 1 row', (await kpi('total')) === '1' && (await page.getByTestId('alert-row').count()) === 1, [await kpi('total'), await page.getByTestId('alert-row').count()])
check('filter chip shown', /Sensor: Acceleration/.test((await page.getByTestId('analysis-active-filters').textContent()) ?? ''))
check('match count shows 1 of 8 incidents', /1 of 8 incidents/.test((await page.getByTestId('filter-match').textContent()) ?? ''), await page.getByTestId('filter-match').textContent())
check('a sensor filter does not turn alerting devices healthy', ((await page.getByTestId('healthy-list').textContent()) ?? '').trim() === 'CCPH Press Motor NDE', await page.getByTestId('healthy-list').textContent())
check('result line carries the filter context', /Sensor: Acceleration/.test((await page.getByTestId('alerts-count').textContent()) ?? ''))
await page.getByTestId('analysis-active-filters').getByRole('button', { name: 'Clear all' }).click()
await page.waitForTimeout(300)
check('clear all restores 8', (await kpi('total')) === '8', await kpi('total'))

// --- Page-level search narrows everything.
await page.getByTestId('analysis-search').locator('input').fill('Drive')
await page.waitForTimeout(400)
check('search → 1 alert, search chip', (await kpi('total')) === '1' && /Search: “Drive”/.test((await page.getByTestId('analysis-active-filters').textContent()) ?? ''), await page.getByTestId('analysis-active-filters').textContent())
await page.getByTestId('filters-clear-all').getByRole('button').click()
await page.waitForTimeout(300)
check('Clear all beside the filters resets the search', (await kpi('total')) === '8' && (await page.getByTestId('analysis-search').locator('input').inputValue()) === '')

// --- Export downloads an .xlsx.
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 15000 }),
  page.getByTestId('export-alerts').click(),
])
check('export produces an xlsx file', download.suggestedFilename().endsWith('.xlsx') && /cbm-alerts/.test(download.suggestedFilename()), download.suggestedFilename())

// --- Jump into Trigger Management.
await page.getByTestId('deteriorating-list').getByRole('button', { name: 'Cooling Fan A1810', exact: true }).click()
await page.getByTestId('inventory-table').waitFor({ state: 'visible', timeout: 10000 })
await page.waitForTimeout(400)
check('analysis page unmounted after the jump', (await page.getByTestId('analysis-page').count()) === 0)
const activeFilters = (await page.getByTestId('active-filters').textContent()) ?? ''
check('inventory search chip carries the device id', /FLVM_A1810/.test(activeFilters), activeFilters)
check('inventory shows exactly that device', (await page.locator('.inventory-table tbody tr').count()) === 1, await page.locator('.inventory-table tbody tr').count())

// --- Back to analysis: cached, no second fetch.
await page.locator('.top-nav').getByText('Alert Analysis').click()
await page.getByTestId('analysis-kpis').getByTestId('kpi-total-value').waitFor({ timeout: 15000 })
await page.waitForTimeout(500)
check('returning to the tab reuses the cached log (still 1 request)', counters.eventLogCalls === 1, counters.eventLogCalls)
check('console clean', errors.length === 0, errors)
await browser.close()
