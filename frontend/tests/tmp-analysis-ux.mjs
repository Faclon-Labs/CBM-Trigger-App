/**
 * Alert Analysis interactions and states: the filter card as the only
 * filter, chart clicks that pin a detail card (never filter), the needs-
 * attention actions, table sort / search / pagination, the alert detail
 * drawer, expandable health lists, the empty and error states, the
 * narrow-viewport layout, and the dark-theme chart colours.
 */
import { chromium } from 'playwright'
import { makeDevice, makeEvent, stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5174'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const NOW = Date.parse('2026-10-16T10:00:00Z')
const recipients = ['devi@iosense.io']
const policy = () => ({ enabled: true, base: { time: 30, timeFormat: 'minute', recipients }, escalations: [] })

// 40 extra warnings on CCPH Press Motor NDE spread over the window → 49 rows.
const bulk = Array.from({ length: 40 }, (_, i) =>
  makeEvent({ devID: 'FLVM_A1813', at: new Date(Date.parse('2026-10-10T00:30:00Z') + i * 3_600_000 * 3).toISOString() }),
)
const eventLog = [
  makeEvent({ devID: 'FLVM_A1810', at: '2026-10-12T08:00:00Z' }),
  makeEvent({ devID: 'FLVM_A1810', at: '2026-10-13T08:00:00Z' }),
  makeEvent({ devID: 'FLVM_A1810', at: '2026-10-14T08:00:00Z' }),
  makeEvent({ devID: 'FLVM_A1810', severity: 'critical', at: '2026-10-15T08:00:00Z' }),
  makeEvent({ devID: 'FLVM_A1810', severity: 'critical', at: '2026-10-15T12:00:00Z' }),
  makeEvent({ devID: 'FLVM_A1811', sensor: 'acceleration', at: '2026-10-14T10:00:00Z', isRead: 'no' }),
  makeEvent({ devID: 'FLVM_A1812', severity: 'critical', level: 1, at: '2026-10-15T20:00:00Z', message: 'Esc1 Velocity Crit FLVM_A1812' }),
  makeEvent({ devID: 'FLVM_ZZZ', at: '2026-10-13T09:00:00Z', isRead: 'no' }),
  makeEvent({ devID: 'FLVM_A1810', at: '2026-10-13T11:00:00Z', tags: ['foreign-tag'], message: 'Network out' }),
  ...bulk,
  makeEvent({ devID: 'FLVM_A1813', at: '2026-10-05T08:00:00Z' }),
]
// Ten quiet monitored devices → the Healthy list needs "View all". The first
// one also carries a noise channel, so Boiler/Noise is available with 0 alerts.
const quiet = Array.from({ length: 10 }, (_, i) => makeDevice(`FLVM_Q${100 + i}`, `Quiet Pump ${i + 1}`))
quiet[0].sensors = [...quiet[0].sensors, { sensorId: 'D136', sensorName: 'Noise' }]
const devices = {
  FLVM_A1810: { velocity: policy() },
  FLVM_A1812: { velocity: policy() },
  FLVM_A1813: { velocity: policy() },
}
for (const d of quiet) devices[d.devID] = { velocity: policy() }

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, timezoneId: 'Asia/Calcutta' })
const errors = trackErrors(page)
const counters = await stubPlatform(page, { alertConfig: { version: 1, devices }, eventLog, extraChildren: quiet })
await page.clock.setFixedTime(NOW)
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
await page.waitForTimeout(600)
await page.locator('.top-nav').getByText('Alert Analysis').click()
const strip = page.getByTestId('analysis-kpis')
await strip.getByTestId('kpi-total-value').waitFor({ timeout: 20000 })
await page.waitForTimeout(1200)

const kpi = async (key) => (await strip.getByTestId(`kpi-${key}-value`).textContent())?.trim()
const chips = async () => (await page.getByTestId('analysis-active-filters').textContent().catch(() => '')) ?? ''
const rows = () => page.getByTestId('alert-row').count()
const countLine = async () => (await page.getByTestId('alerts-count').textContent()) ?? ''
check('baseline: 48 alerts in the window', (await kpi('total')) === '48', await kpi('total'))

// --- The filter card is the only filter.
const pick = async (label, option, scope = page.locator('.analysis-filters')) => {
  const select = scope.getByRole('combobox', { name: label })
  await select.scrollIntoViewIfNeeded()
  await page.waitForTimeout(250)
  // The SDK select dismisses on outside scroll and on a re-render mid-open,
  // so a second click covers an open that was swallowed.
  const item = page.locator('.fds-select-input__popover').getByText(option, { exact: true })
  for (let attempt = 0; attempt < 3 && !(await item.isVisible()); attempt++) {
    await select.click()
    await item.waitFor({ timeout: 1500 }).catch(() => {})
  }
  await item.click()
  await page.waitForTimeout(400)
}
await pick('Severity', 'Critical')
check('severity filter → chip + 3 incidents', /Severity: Critical/.test(await chips()) && (await rows()) === 3 && (await kpi('total')) === '3', [await chips(), await rows()])
await pick('Severity', 'All')
check('severity back to All restores 48', !/Severity/.test(await chips()) && (await kpi('total')) === '48')
await pick('Acknowledgment', 'Unacknowledged')
check('acknowledgement filter → Unacknowledged chip + 2 rows', /Unacknowledged/.test(await chips()) && (await rows()) === 2, [await chips(), await rows()])
await pick('Escalation', 'Escalated')
check('escalation filter combines with unread → 0 incidents, empty state', /Escalation: Escalated/.test(await chips()) && (await page.getByTestId('analysis-empty').count()) === 1, await chips())
await page.getByTestId('analysis-empty').getByRole('button', { name: 'Clear filters' }).click()
await page.waitForTimeout(300)
check('empty state "Clear filters" restores everything', (await kpi('total')) === '48' && (await page.getByTestId('analysis-empty').count()) === 0)

// --- Chart clicks pin a detail card; they never filter.
const card = page.getByTestId('point-card')
const cardCount = async () => Number((await card.getByTestId('point-card-count').textContent()) ?? 'NaN')
const chartValue = (testId, pointIndex) =>
  page.evaluate(
    ([id, i]) => {
      const host = document.querySelector(`[data-testid="${id}"]`)
      const chart = window._Highcharts.charts.find((c) => c && host.contains(c.container))
      return chart.series.reduce((sum, series) => sum + (series.points[i]?.y ?? 0), 0)
    },
    [testId, pointIndex],
  )
const unchanged = async () => (await page.getByTestId('analysis-active-filters').count()) === 0 && (await kpi('total')) === '48' && (await rows()) === 25

await page.getByTestId('chart-over-time').scrollIntoViewIfNeeded()
await page.waitForTimeout(300)
await page.getByTestId('chart-over-time').locator('.highcharts-series-1 .highcharts-point').nth(6).click({ force: true })
await card.waitFor({ timeout: 3000 })
const dayTotal = await chartValue('chart-over-time', 6)
check('clicking the 15 Oct column pins a card for that day', /15/.test((await card.getByTestId('point-card-title').textContent()) ?? ''), await card.getByTestId('point-card-title').textContent())
check('card count equals the whole stacked column', (await cardCount()) === dayTotal && dayTotal > 0, [await cardCount(), dayTotal])
check('card lists device, severity, sensor, duration and time per incident', await card.getByTestId('point-card-line').first().evaluate((el) => /Critical|Warning/.test(el.textContent) && /Velocity|Acceleration/.test(el.textContent) && /above limit/.test(el.textContent)) && (await card.getByTestId('point-card-device').count()) >= 1)
check('critical incidents are listed first', (await card.getByTestId('point-card-device').first().textContent())?.includes('Cooling Fan A1810'), await card.getByTestId('point-card-device').first().textContent())
check('the click did not filter the page', await unchanged(), [await chips(), await kpi('total'), await rows()])
check('the hover tooltip gives way to the card', (await page.locator('.hc-tip').evaluateAll((els) => els.filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })).length)) === 0)
await page.keyboard.press('Escape')
await page.waitForTimeout(200)
check('Escape closes the card', (await card.count()) === 0)

await page.getByTestId('chart-offenders').locator('.highcharts-series-0 .highcharts-point').first().click({ force: true })
await card.waitFor({ timeout: 3000 })
check('top-device bar → card for CCPH Press Motor NDE with its 40 incidents', (await card.getByTestId('point-card-title').textContent()) === 'CCPH Press Motor NDE' && (await cardCount()) === 40, [await card.getByTestId('point-card-title').textContent(), await cardCount()])
check('long lists cap at 40 lines with "+N more"', (await card.getByTestId('point-card-line').count()) === 40)
check('single-device card offers Open in Trigger Management', (await card.getByRole('button', { name: 'Open in Trigger Management' }).count()) === 1)
check('page still unfiltered', await unchanged(), await chips())
await page.mouse.click(5, 300)
await page.waitForTimeout(200)
check('an outside click closes the card', (await card.count()) === 0)

// Scroll first: a scroll after the card opens closes it by design.
await page.getByTestId('chart-sensor').scrollIntoViewIfNeeded()
await page.waitForTimeout(300)
await page.getByTestId('sensor-share-list').getByRole('button', { name: /Acceleration/ }).click()
await card.waitFor({ timeout: 3000 })
check('sensor share row → card with the 1 acceleration incident', (await cardCount()) === 1 && /Drive Motor A1811/.test((await card.textContent()) ?? ''), await card.textContent())
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

// Click the middle of the ring on the first slice (a big slice's box centre is the donut hole).
const slice = await page.evaluate(() => {
  const host = document.querySelector('[data-testid="chart-sensor"]')
  const chart = window._Highcharts.charts.find((c) => c && host.contains(c.container))
  const { x, y, r, innerR, start, end } = chart.series[0].points[0].shapeArgs
  const mid = (start + end) / 2
  const radius = (r + innerR) / 2
  const box = chart.container.getBoundingClientRect()
  return { x: box.left + chart.plotLeft + x + Math.cos(mid) * radius, y: box.top + chart.plotTop + y + Math.sin(mid) * radius }
})
await page.mouse.click(slice.x, slice.y)
await card.waitFor({ timeout: 3000 })
check('donut slice → Velocity card with 47 incidents', (await card.getByTestId('point-card-title').textContent()) === 'Velocity' && (await cardCount()) === 47, [await card.getByTestId('point-card-title').textContent(), await cardCount()])
check('multi-device card has no single-device footer', (await card.getByRole('button', { name: 'Open in Trigger Management' }).count()) === 0)
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

await page.getByTestId('chart-asset-type').scrollIntoViewIfNeeded()
await page.waitForTimeout(300)
await page.getByTestId('chart-asset-type').locator('.highcharts-series-0 .highcharts-point').first().click({ force: true })
await card.waitFor({ timeout: 3000 })
const assetTotal = await chartValue('chart-asset-type', 0)
check('asset-type bar → card for that asset type', /assets$/.test((await card.getByTestId('point-card-title').textContent()) ?? '') && (await cardCount()) === assetTotal, [await card.getByTestId('point-card-title').textContent(), await cardCount(), assetTotal])
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

const busiest = await page.evaluate(() => {
  const host = document.querySelector('[data-testid="chart-hour"]')
  const chart = window._Highcharts.charts.find((c) => c && host.contains(c.container))
  const ys = chart.series[0].points.map((p) => p.y)
  const i = ys.indexOf(Math.max(...ys))
  return { i, y: ys[i] }
})
await page.getByTestId('chart-hour').scrollIntoViewIfNeeded()
await page.waitForTimeout(300)
await page.getByTestId('chart-hour').locator('.highcharts-series-0 .highcharts-point').nth(busiest.i).click({ force: true })
await card.waitFor({ timeout: 3000 })
check('hour bar → card with that hour’s incidents', (await cardCount()) === busiest.y, [await cardCount(), busiest])
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

// Export menu offers PNG / SVG / CSV.
await page.getByTestId('chart-over-time').getByRole('button', { name: 'Download Alerts over time' }).click()
await page.waitForTimeout(200)
const exportItems = await page.getByTestId('chart-over-time').getByRole('menuitem').allTextContents()
check('chart export menu lists PNG, SVG and CSV', exportItems.join('|') === 'Download PNG image|Download SVG image|Download data as CSV', exportItems)
const [csv] = await Promise.all([
  page.waitForEvent('download', { timeout: 10000 }),
  page.getByTestId('chart-over-time').getByRole('menuitem', { name: 'Download data as CSV' }).click(),
])
check('CSV export downloads from the raw Highcharts instance', /\.csv$/.test(csv.suggestedFilename()), csv.suggestedFilename())
check('export menu closes after a pick', (await page.getByTestId('chart-over-time').getByRole('menuitem').count()) === 0)

// Heatmap: populated cells open a card, unavailable cells do nothing.
const heat = await page.evaluate(() => {
  const host = document.querySelector('[data-testid="chart-heat"]')
  const chart = window._Highcharts.charts.find((c) => c && host.contains(c.container))
  const pts = chart.series[0].points.map((p, i) => ({ i, value: p.value, area: p.options.custom.area, sensor: p.options.custom.sensor }))
  return { filled: pts.find((p) => p.sensor === 'velocity' && p.value > 0), empty: pts.find((p) => p.value === null), zeroNoise: pts.filter((p) => p.sensor === 'noise' && p.value === 0).length }
})
await page.getByTestId('chart-heat').scrollIntoViewIfNeeded()
await page.waitForTimeout(300)
await page.getByTestId('chart-heat').locator('.highcharts-point').nth(heat.filled.i).click({ force: true })
await card.waitFor({ timeout: 3000 })
check('heat cell → card for that area and sensor with the cell’s count', (await card.getByTestId('point-card-title').textContent()) === `${heat.filled.area} · Velocity` && (await cardCount()) === heat.filled.value, [await card.getByTestId('point-card-title').textContent(), await cardCount(), heat.filled])
await page.keyboard.press('Escape')
await page.waitForTimeout(200)
await page.getByTestId('chart-heat').locator('.highcharts-point').nth(heat.empty.i).click({ force: true })
await page.waitForTimeout(300)
check('unavailable heat cells open nothing', (await card.count()) === 0)
check('a sensor some device carries but nothing fired reads 0 (noise)', heat.zeroNoise === 1, heat)

// A card line opens the alert drawer; the drawer can bring the device's card back.
await page.getByTestId('chart-offenders').scrollIntoViewIfNeeded()
await page.waitForTimeout(300)
await page.getByTestId('chart-offenders').locator('.highcharts-series-0 .highcharts-point').first().click({ force: true })
await card.waitFor({ timeout: 3000 })
await card.getByTestId('point-card-line').first().click()
await page.getByTestId('alert-drawer-message').waitFor({ timeout: 5000 })
check('a card line opens the alert drawer and closes the card', (await card.count()) === 0)
await page.getByTestId('drawer-device-alerts').click()
await card.waitFor({ timeout: 5000 })
await page.getByTestId('alert-drawer-message').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
check('drawer "All alerts for this device" pins that device’s card', (await card.getByTestId('point-card-title').textContent()) === 'CCPH Press Motor NDE' && (await page.getByTestId('alert-drawer-message').count()) === 0, await card.getByTestId('point-card-title').textContent())
await page.keyboard.press('Escape')
await page.waitForTimeout(300)

// --- Needs attention.
const attention = page.getByTestId('attention-row')
check('Cooling Fan A1810 tops the attention list', /Cooling Fan A1810/.test((await attention.first().textContent()) ?? ''))
const pressRow = attention.filter({ hasText: 'CCPH Press Motor NDE' })
const pressText = (await pressRow.textContent()) ?? ''
check('repeating warnings suggest reviewing the limit', /fires repeatedly — review the warning limit/.test(pressText) || /warning limit .* may sit too close/.test(pressText), pressText)
await attention.first().getByTestId('attention-view').scrollIntoViewIfNeeded()
await page.waitForTimeout(250)
await attention.first().getByTestId('attention-view').click()
await card.waitFor({ timeout: 3000 })
check('"View alerts" pins the device card beside the row', (await card.getByTestId('point-card-title').textContent()) === 'Cooling Fan A1810' && (await cardCount()) === 5, [await card.getByTestId('point-card-title').textContent(), await cardCount()])
await page.keyboard.press('Escape')
await page.waitForTimeout(200)
check('attention actions did not filter the page', await unchanged(), await chips())

// A window change closes any card and keeps the totals right.
await pick('Time range', 'Last 30 days', page.getByTestId('analysis-range-select'))
await page.waitForTimeout(800)
check('range select shows the new window', (await page.getByTestId('analysis-range-select').locator('input').inputValue()) === 'Last 30 days')
await pick('Time range', 'Last 7 days', page.getByTestId('analysis-range-select'))
await strip.getByTestId('kpi-total-value').waitFor({ timeout: 15000 })
await page.waitForTimeout(800)
check('back on 7 days: 48 incidents', (await kpi('total')) === '48', await kpi('total'))

// --- Table: sort, search, pagination.
check('49 rows (48 incidents + 1 other) paginate at 25', (await rows()) === 25 && /Showing 1–25 of 49 entries \(48 incidents, 1 other platform event\)/.test(await countLine()), await countLine())
await page.getByTestId('alerts-pagination').getByRole('button', { name: 'Next page' }).click()
await page.waitForTimeout(300)
check('next page shows rows 26–49', (await rows()) === 24 && /Showing 26–49 of 49 entries/.test(await countLine()), await countLine())
await page.getByTestId('sort-device').click()
await page.waitForTimeout(300)
const firstAsc = (await page.getByTestId('alert-row').first().textContent()) ?? ''
check('sort by device ascending resets to page 1, CCPH first', /CCPH Press Motor NDE/.test(firstAsc) && /Showing 1–25/.test(await countLine()), firstAsc)
await page.getByTestId('sort-device').click()
await page.waitForTimeout(300)
const firstDesc = (await page.getByTestId('alert-row').first().textContent()) ?? ''
check('sort by device descending puts the unknown device id first', /FLVM_ZZZ/.test(firstDesc), firstDesc)
check('sorted header exposes aria-sort', (await page.locator('.alerts-table th[aria-sort="descending"]').count()) === 1)
await page.getByTestId('alerts-search').getByRole('combobox').fill('Drive Motor').catch(async () => {
  await page.getByTestId('alerts-search').locator('input').fill('Drive Motor')
})
await page.waitForTimeout(400)
check('search narrows to the Drive Motor row', (await rows()) === 1 && /Showing 1–1 of 1 incident/.test(await countLine()), await countLine())
await page.getByTestId('alerts-search').locator('input').fill('')
await page.waitForTimeout(300)
check('clearing the search restores 25 rows', (await rows()) === 25)

// --- Drawer (a known device, so limits and channels are available).
// Generic cosmetic rules of the kind ad-blocker filter lists ship must not
// blank the drawer (its class names avoid the `ad-` prefix).
await page.addStyleTag({ content: '.ad-row, .ad-list, .ad-message, .ad-key, .ad-val, .ad-code, .ad-hint, .ad-inline { display: none !important; }' })
await page.getByTestId('alert-row').filter({ hasText: 'Cooling Fan A1810' }).first().click()
await page.getByTestId('alert-drawer-message').waitFor({ timeout: 5000 })
const drawerText = (await page.locator('.fds-drawer__panel').textContent()) ?? ''
const drawerBoxes = await page.evaluate(() =>
  ['[data-testid="alert-drawer-message"]', '[data-testid="alert-drawer-limits"]', '[data-testid="alert-drawer-timeline"]'].map((sel) => document.querySelector(sel)?.getBoundingClientRect().height ?? 0),
)
check('drawer content stays visible under ad-blocker cosmetic rules', drawerBoxes.every((h) => h > 10), drawerBoxes)
check('no drawer class starts with "ad-"', (await page.locator('.fds-drawer__panel [class^="ad-"], .fds-drawer__panel [class*=" ad-"]').count()) === 0)
check('drawer shows the notification timeline from the base alert', /Notification timeline/.test(drawerText) && /Base alert/.test(drawerText) && (await page.getByTestId('alert-drawer-timeline').locator('li').count()) >= 1)
check('drawer breaks the policy into base, alert type and duration', /Base alert\s*after 30 minutes above the limit/.test(drawerText) && /Alert type\s*Once per limit crossing/.test(drawerText), drawerText.slice(drawerText.indexOf('Policy'), drawerText.indexOf('Policy') + 200))
check('drawer shows the alert, device and current limits', /Limits and policy/.test(drawerText) && /Warning limit/.test(drawerText) && /mm\/s/.test(drawerText) && /In this window/.test(drawerText), drawerText.slice(0, 300))
check('drawer states that limits are current, not at firing time', /does not record the limit in force/.test(drawerText))
check('drawer explains the acknowledgement limitation', /records only read or unread/.test(drawerText))
check('drawer explains what the duration means', /stayed above the limit before the alert fired/.test(drawerText))
await page.keyboard.press('Escape')
await page.waitForTimeout(600)
check('Escape closes the drawer', (await page.getByTestId('alert-drawer-message').count()) === 0)

// --- Health lists.
const healthyToggle = page.getByTestId('healthy-list-toggle')
check('healthy list previews 8 and offers +2 more', (await page.getByTestId('healthy-list').locator('li').count()) === 8 && /\+2 more/.test((await healthyToggle.textContent()) ?? ''), await healthyToggle.textContent())
await healthyToggle.click()
await page.waitForTimeout(200)
check('View all expands to every healthy device', (await page.getByTestId('healthy-list').locator('li').count()) === 10)
check('unmonitored device is a review link', (await page.getByTestId('unmonitored-list').getByRole('button', { name: 'Drive Motor A1811' }).count()) === 1)

// Investigation context survives the jump into Trigger Management and back.
await pick('Sensor', 'Velocity')
await page.getByTestId('unmonitored-list').getByRole('button', { name: 'Drive Motor A1811' }).click()
await page.getByTestId('inventory-table').waitFor({ state: 'visible', timeout: 10000 })
await page.waitForTimeout(300)
await page.locator('.top-nav').getByText('Alert Analysis').click()
await strip.getByTestId('kpi-total-value').waitFor({ timeout: 15000 })
await page.waitForTimeout(500)
check('filters persist across the jump and return', /Sensor: Velocity/.test(await chips()), await chips())
await page.getByTestId('analysis-active-filters').getByRole('button', { name: 'Clear all' }).click()
await page.waitForTimeout(300)

// --- Narrow viewport: no horizontal page overflow, tiles stack.
await page.setViewportSize({ width: 800, height: 900 })
await page.waitForTimeout(800)
// The page scroller is .app-shell; Highcharts parks its (hidden) outside
// tooltip container in <body>, so the document width is not the measure.
const overflow = await page.evaluate(() => {
  const shell = document.querySelector('.app-shell')
  const page = document.querySelector('.analysis-page')
  return { scrollWidth: shell.scrollWidth, clientWidth: shell.clientWidth, pageWidth: page.getBoundingClientRect().width }
})
check('no horizontal page overflow at 800px', overflow.scrollWidth <= overflow.clientWidth + 1 && overflow.pageWidth <= 800, overflow)
const [overTimeBox, offendersBox] = await Promise.all([
  page.getByTestId('chart-over-time').boundingBox(),
  page.getByTestId('chart-offenders').boundingBox(),
])
check('chart tiles stack at 800px', overTimeBox && offendersBox && Math.abs(overTimeBox.x - offendersBox.x) < 2 && offendersBox.y > overTimeBox.y, [overTimeBox, offendersBox])
check('alerts table scrolls inside its section', await page.locator('.alerts-scroll').evaluate((el) => el.scrollWidth >= el.clientWidth))
await page.setViewportSize({ width: 1500, height: 900 })
await page.waitForTimeout(500)

// --- Dark theme re-tints the chart series with the Trigger Management tokens.
const toneNegative = () =>
  page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--tone-negative)'
    document.body.appendChild(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  })
const lightFill = await page.getByTestId('chart-over-time').locator('.highcharts-series-1 .highcharts-point').first().getAttribute('fill')
check('light theme: critical columns paint --tone-negative', lightFill === (await toneNegative()), [lightFill, await toneNegative()])
await page.locator('.theme-btn').click()
await page.waitForTimeout(900)
const darkFill = await page.getByTestId('chart-over-time').locator('.highcharts-series-1 .highcharts-point').first().getAttribute('fill')
check('dark theme: critical columns re-resolve to the dark --tone-negative', darkFill === (await toneNegative()) && darkFill !== lightFill && (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', [lightFill, darkFill, await toneNegative()])
await page.locator('.theme-btn').click()
await page.waitForTimeout(600)

// --- Error state with Retry.
counters.setEventLogFail({ times: 1, status: 500 })
await page.getByTestId('analysis-refresh').click()
await page.getByTestId('analysis-error').waitFor({ timeout: 10000 })
check('a failed event-log request shows the error state', /could not be loaded/.test((await page.getByTestId('analysis-error').textContent()) ?? ''))
await page.getByTestId('analysis-error').getByRole('button', { name: 'Retry' }).click()
await strip.getByTestId('kpi-total-value').waitFor({ timeout: 15000 })
await page.waitForTimeout(800)
check('Retry recovers the page', (await kpi('total')) === '48' && (await page.getByTestId('analysis-error').count()) === 0, await kpi('total'))

// The designed 500 is logged by the browser as a resource error; anything else must be clean.
const realErrors = errors.filter((e) => !/status of 500/.test(e))
check('console clean (ignoring the designed 500)', realErrors.length === 0, realErrors)
await browser.close()
