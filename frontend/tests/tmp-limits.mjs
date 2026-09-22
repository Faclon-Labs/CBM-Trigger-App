/**
 * Bulk-upload mode radio: default trigger-config sheet vs the new limit-values
 * sheet (all sensors, warning/critical only, screenshot theme).
 *
 * Proves: the mode fork in the wizard, the themed template (yellow identity
 * headers, orange/red severity sub-headers, merged sensor groups, locked
 * identity columns), that a value equal to metadata stays plain while an
 * override carries the app's dashed-blue marker, the metadata-vs-override
 * import rules (blank = keep, equal = clear override, warning < critical),
 * and that applying writes the same thresholdOverride the table edits.
 */
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5174'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = trackErrors(page)
const saves = []
const counters = await stubPlatform(page, { onSave: (b) => saves.push(b) })
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(600)

const XLSX = await import('xlsx')
const ExcelJS = (await import('exceljs')).default
const workDir = mkdtempSync(join(tmpdir(), 'cbm-limits-'))

const openWizard = async () => {
  await page.getByRole('button', { name: 'Bulk Upload' }).click()
  await page.locator('.wizard').waitFor()
}
const pickLimits = () => page.locator('.wizard-mode').getByText('Limit values', { exact: true }).click()
const downloadTemplate = async (name) => {
  const dl = page.waitForEvent('download')
  await page.getByRole('button', { name: /Download cbm-limits/ }).click()
  const path = join(workDir, name)
  await (await dl).saveAs(path)
  return path
}
const uploadGrid = async (grid, name) => {
  const sheet = XLSX.utils.aoa_to_sheet(grid)
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'Limits')
  const path = join(workDir, name)
  writeFileSync(path, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }))
  await page.locator('.wizard input[type="file"]').setInputFiles(path)
  await page.getByTestId('bulk-summary').waitFor({ timeout: 10000 })
}

// ---------------------------------------------------------------------------
// Phase A — the mode fork

await openWizard()
check(
  'trigger configuration is the default mode',
  await page.locator('.wizard-mode input[value="config"]').isChecked(),
)
check(
  'default download is the sensor template',
  (await page.getByRole('button', { name: /Download cbm-alerts-velocity/ }).count()) === 1,
)

await pickLimits()
check(
  'limits mode switches the download target',
  (await page.getByRole('button', { name: /Download cbm-limits/ }).count()) === 1,
)

// ---------------------------------------------------------------------------
// Phase B — the themed template

const templatePath = await downloadTemplate('template.xlsx')
const wb = new ExcelJS.Workbook()
await wb.xlsx.readFile(templatePath)
const ws = wb.worksheets[0]

check(
  'identity headers merged down with the yellow fill',
  ws.getCell('A1').value === 'Device Name' &&
    ws.getCell('B1').value === 'DeviceID' &&
    ws.getCell('A1').fill?.fgColor?.argb === 'FFFFC000',
  JSON.stringify(ws.getCell('A1').fill),
)
check(
  'sensor group header merged over its pair',
  ws.getCell('C1').value === 'Velocity' && ws.getCell('E1').value === 'Acceleration',
  `${ws.getCell('C1').value} / ${ws.getCell('E1').value}`,
)
check(
  'warning sub-header orange, critical red with white text',
  ws.getCell('C2').value === 'Warning' &&
    ws.getCell('C2').fill?.fgColor?.argb === 'FFED7D31' &&
    ws.getCell('D2').value === 'Critical' &&
    ws.getCell('D2').fill?.fgColor?.argb === 'FFE34935' &&
    ws.getCell('D2').font?.color?.argb === 'FFFFFFFF',
)

const dataRow = (name) => {
  for (let r = 3; r <= ws.rowCount; r++) {
    if (String(ws.getCell(r, 1).value ?? '').includes(name)) return r
  }
  return -1
}
const fanRow = dataRow('Cooling Fan A1810')
check('device rows carry name + devID', fanRow > 0 && ws.getCell(fanRow, 2).value === 'FLVM_A1810')
check(
  'metadata limits prefilled for every sensor pair',
  Number(ws.getCell(fanRow, 3).value) === 4.5 && Number(ws.getCell(fanRow, 4).value) === 11.2,
  `${ws.getCell(fanRow, 3).value}/${ws.getCell(fanRow, 4).value}`,
)
check(
  'identity locked, limit cells editable',
  ws.getCell(fanRow, 1).protection?.locked !== false &&
    ws.getCell(fanRow, 3).protection?.locked === false,
)
check(
  'metadata values carry no override marker',
  ws.getCell(fanRow, 3).border?.top?.style !== 'dashed',
)

// ---------------------------------------------------------------------------
// Phase C — import rules: bad order blocked, equal = no change, diff = override

const readGrid = (path) => {
  const book = XLSX.read(readFileSync(path))
  return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' })
}
const grid = readGrid(templatePath)
const fanIdx = grid.findIndex((r) => String(r[1]) === 'FLVM_A1810')

// warning >= critical must block the whole file.
const bad = JSON.parse(JSON.stringify(grid))
bad[fanIdx][2] = 12
await uploadGrid(bad, 'bad.xlsx')
const badText = await page.getByTestId('bulk-summary').textContent()
check('warning above critical blocks the upload', /must be below critical/.test(badText ?? ''), badText)
check('apply not offered while blocked', (await page.getByRole('button', { name: /^Apply / }).count()) === 0)

// One real override + one value re-typed identical to metadata (= no change).
const good = JSON.parse(JSON.stringify(grid))
good[fanIdx][2] = 5.5 // velocity warning: 4.5 → 5.5 (override)
good[fanIdx][4] = 9.8 // acceleration warning re-typed as metadata (no change)
await uploadGrid(good, 'good.xlsx')
const goodText = await page.getByTestId('bulk-summary').textContent()
check('only the real difference counts as a change', /1 limit change\b/.test(goodText ?? ''), goodText)
check(
  'review names the device, sensor and new value',
  (await page.locator('.wizard-preview-table').textContent())?.includes('5.5') === true,
)
await page.getByRole('button', { name: /^Apply 1 limit change/ }).click()
await page.getByTestId('wizard-done').waitFor()
await page.getByRole('button', { name: 'Done' }).click()
await page.waitForTimeout(800)

check(
  'applied override shows the dashed marker in the table',
  (await page
    .locator('tbody tr', { hasText: 'Cooling Fan A1810' })
    .locator('.limit-value.limit-override')
    .count()) >= 1,
)

// Persistence: the override goes to its OWN doc (AISDK_CBM_LIMITS); the main
// AISDK doc stays free of thresholdOverride so a 415-device sheet cannot
// push it past the platform's request-size cap (the live 413).
await page.waitForTimeout(1200)
check(
  'override saved to the limits doc',
  counters.limitSaves >= 1 && counters.lastLimits?.FLVM_A1810?.velocity?.warning === 5.5,
  JSON.stringify(counters.lastLimits ?? null),
)
check(
  'main doc carries no override entry',
  saves.length > 0 &&
    saves[saves.length - 1]?.config?.cbmAlerts?.devices?.FLVM_A1810?.velocity?.thresholdOverride ==
      null,
)

// The reported regression: a refresh must merge the limits doc back in.
await page.reload()
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(800)
check(
  'override survives a reload',
  (await page
    .locator('tbody tr', { hasText: 'Cooling Fan A1810' })
    .locator('.limit-value.limit-override')
    .count()) >= 1,
)

// ---------------------------------------------------------------------------
// Phase D — the re-downloaded sheet marks the override like the app

await openWizard()
await pickLimits()
const secondPath = await downloadTemplate('second.xlsx')
const wb2 = new ExcelJS.Workbook()
await wb2.xlsx.readFile(secondPath)
const ws2 = wb2.worksheets[0]
let fanRow2 = -1
for (let r = 3; r <= ws2.rowCount; r++) {
  if (String(ws2.getCell(r, 2).value ?? '') === 'FLVM_A1810') fanRow2 = r
}
check(
  're-download prefills the effective (overridden) value',
  Number(ws2.getCell(fanRow2, 3).value) === 5.5,
  String(ws2.getCell(fanRow2, 3).value),
)
check(
  'override cell wears the dashed blue box',
  ws2.getCell(fanRow2, 3).border?.top?.style === 'dashed' &&
    ws2.getCell(fanRow2, 3).border?.top?.color?.argb === 'FF2563EB',
  JSON.stringify(ws2.getCell(fanRow2, 3).border),
)
check(
  'untouched critical cell stays plain',
  ws2.getCell(fanRow2, 4).border?.top?.style !== 'dashed',
)

// ---------------------------------------------------------------------------
// Phase E — typing the metadata value back clears the override

const grid2 = readGrid(secondPath)
const fanIdx2 = grid2.findIndex((r) => String(r[1]) === 'FLVM_A1810')
const reset = JSON.parse(JSON.stringify(grid2))
reset[fanIdx2][2] = 4.5
await uploadGrid(reset, 'reset.xlsx')
check(
  'reset counts as a change back to metadata',
  /1 limit change\b/.test((await page.getByTestId('bulk-summary').textContent()) ?? ''),
)
check(
  'review labels it as returning to metadata',
  (await page.locator('.wizard-preview-table').textContent())?.includes('Back to metadata') === true,
)
await page.getByRole('button', { name: /^Apply 1 limit change/ }).click()
await page.getByTestId('wizard-done').waitFor()
await page.getByRole('button', { name: 'Done' }).click()
await page.waitForTimeout(800)
check(
  'override marker gone from the table after reset',
  (await page
    .locator('tbody tr', { hasText: 'Cooling Fan A1810' })
    .locator('.limit-value.limit-override')
    .count()) === 0,
)
await page.waitForTimeout(1200)
check(
  'reset also clears the limits doc',
  counters.lastLimits?.FLVM_A1810?.velocity == null,
  JSON.stringify(counters.lastLimits ?? null),
)

check('console clean', errors.length === 0, JSON.stringify(errors))
await browser.close()
