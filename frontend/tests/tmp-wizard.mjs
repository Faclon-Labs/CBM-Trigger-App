/** Import wizard round-trip with the styled/protected exceljs template. */
import { chromium } from 'playwright'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') => console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)
const workDir = mkdtempSync(join(tmpdir(), 'cbm-wizard-'))

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
const errors = trackErrors(page)
await stubPlatform(page)
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(800)

// Header has NO standalone template/export icons anymore
check('header has only Bulk Upload (Refresh removed for the top loader)', (await page.locator('.page-header button').count()) === 1)

// Add an (unconfigured) 2nd escalation column via the header kebab — the
// downloaded template must include its columns too.
await page.getByRole('button', { name: 'Column actions' }).click()
await page.getByText('Add Escalation').click()
check('2nd escalation column added', (await page.getByRole('columnheader', { name: 'Level 2' }).count()) === 1)

// Filter to Mechanical first → template must be filter-scoped (2 devices)
await page.getByRole('combobox', { name: 'Asset Type' }).click()
await page.getByRole('menuitemradio', { name: 'Mechanical' }).click()

// Open wizard via header Bulk Upload button
await page.getByRole('button', { name: 'Bulk Upload' }).click()
const modal = page.locator('.wizard')
await modal.waitFor()

// Download template
const dl = page.waitForEvent('download')
await modal.getByRole('button', { name: /Download cbm-alerts-velocity/ }).click()
const download = await dl
const templatePath = join(workDir, 'template.xlsx')
await download.saveAs(templatePath)

// ── Inspect the template with exceljs: headers, styles, protection ────
const ExcelJS = (await import('exceljs')).default
const wb = new ExcelJS.Workbook()
await wb.xlsx.readFile(templatePath)
const ws = wb.worksheets[0]

const headerRow = ws.getRow(1)
const headers = []
headerRow.eachCell((c) => headers.push(String(c.value)))
check(
  'renamed headers',
  headers[0] === 'Device Name' &&
    headers[1] === 'Sensor' &&
    headers[2] === 'Warning Limit' &&
    headers[3] === 'Critical Limit' &&
    headers[4] === 'Status' &&
    headers[5] === 'Base Duration (min/hr)' &&
    headers[6] === 'Base Recipients' &&
    headers[7] === 'Base Occurrence Value' &&
    headers[8] === '1st Escalation Duration (min/hr)' &&
    headers[9] === '1st Escalation Recipients',
  JSON.stringify(headers),
)
check(
  'added-but-unconfigured column included',
  headers[10] === '2nd Escalation Duration (min/hr)' && headers[11] === '2nd Escalation Recipients',
  JSON.stringify(headers.slice(10)),
)
check('template filter-scoped (2 data rows)', ws.rowCount === 3, `rowCount=${ws.rowCount}`)
check('header row bold', headerRow.getCell(1).font?.bold === true)
check(
  'cells centered',
  ws.getRow(2).getCell(1).alignment?.horizontal === 'center' &&
    ws.getRow(2).getCell(1).alignment?.vertical === 'middle',
)
check('sensor value capitalized', ws.getRow(2).getCell(2).value === 'Velocity', String(ws.getRow(2).getCell(2).value))
check('sheet protection enabled', ws.sheetProtection?.sheet === true, JSON.stringify(ws.sheetProtection))
const identityLocked = ws.getRow(2).getCell(1).protection?.locked !== false
const statusUnlocked = ws.getRow(2).getCell(5).protection?.locked === false
const baseUnlocked =
  ws.getRow(2).getCell(6).protection?.locked === false &&
  ws.getRow(2).getCell(7).protection?.locked === false
const baseOccLocked = ws.getRow(2).getCell(8).protection?.locked !== false
const escalationUnlocked = ws.getRow(2).getCell(9).protection?.locked === false
check('identity/limit columns locked', identityLocked)
check('status + base + escalation columns editable', statusUnlocked && baseUnlocked && escalationUnlocked)
check('derived Base Occurrence Value column LOCKED', baseOccLocked)

// ── Fill it in (new header names, min/hr durations) and upload ───────
const XLSX = await import('xlsx')
const book = XLSX.read(readFileSync(templatePath))
const records = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' })
records[0].Status = 'enabled'
// Explicit base columns must WIN over the L1 seed for this device…
records[0]['Base Duration (min/hr)'] = '5min'
records[0]['Base Recipients'] = 'rahul@iosense.io'
records[0]['1st Escalation Duration (min/hr)'] = '45min'
records[0]['1st Escalation Recipients'] = 'vijay@iosense.io; devi@iosense.io'
records[1].Status = 'enabled'
// …while empty base cells on this one fall back to L1 seeding (occ 100).
records[1]['1st Escalation Duration (min/hr)'] = '2hr'
records[1]['1st Escalation Recipients'] = 'rahul@iosense.io'
records.push({
  'Device Name': 'Ghost Device',
  Sensor: 'Velocity',
  Status: 'enabled',
  '1st Escalation Duration (min/hr)': '10min',
  '1st Escalation Recipients': 'x@y.z',
})
const outSheet = XLSX.utils.json_to_sheet(records)
const outBook = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(outBook, outSheet, 'filled')
const filledPath = join(workDir, 'filled.xlsx')
writeFileSync(filledPath, XLSX.write(outBook, { type: 'buffer', bookType: 'xlsx' }))

await page.locator('.wizard input[type="file"]').setInputFiles(filledPath)
const summary = page.getByTestId('bulk-summary')
await summary.waitFor({ timeout: 10000 })
const summaryText = await summary.textContent()
check('review shows 2 valid', summaryText?.includes('2 valid') === true, summaryText ?? '')
check('ghost skipped', summaryText?.includes('Ghost Device') === true && summaryText?.includes('Skipped') === true)
const wizardText = await page.locator('.wizard').textContent()
check('preview shows 45min + 2hr', wizardText?.includes('45min') === true && wizardText?.includes('2hr') === true)
check('preview shows recipient name', wizardText?.includes('Vijay Chintala') === true)
check('preview shows explicit base 5min', wizardText?.includes('5min') === true, wizardText?.slice(0, 400) ?? '')

// Apply → done → table reflects it
await page.getByRole('button', { name: /^Apply 2 devices$/ }).click()
await page.getByTestId('wizard-done').waitFor()
await page.getByRole('button', { name: 'Done' }).click()
const row1 = await page.locator('tbody tr:first-child').textContent()
check('table shows 45min escalation', row1?.includes('45min') === true && row1?.includes('Vijay') === true, row1 ?? '')
const row2 = await page.locator('tbody tr:nth-child(2)').textContent()
check('table shows 2hr escalation', row2?.includes('2hr') === true, row2 ?? '')
const base1 = await page.locator('tbody tr:first-child .col-base .esc-card').textContent()
check('explicit base applied (5min Rahul)', base1?.includes('5min') === true && base1?.includes('Rahul') === true, base1 ?? '')
const base2 = await page.locator('tbody tr:nth-child(2) .col-base .esc-card').textContent()
check('empty base cells seed from L1 (30min Rahul)', base2?.includes('30min') === true && base2?.includes('Rahul') === true, base2 ?? '')

console.log('console errors:', JSON.stringify(errors))
await browser.close()
