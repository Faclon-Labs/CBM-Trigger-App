/** Scroll-collapse layout, top tabs, sticky borders, modal fit (30+ rows). */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors, makeDevice } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') => console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const extraChildren = Array.from({ length: 30 }, (_, i) =>
  makeDevice(`FLVM_X${1000 + i}`, `EXTRA UNIT#${i} SA FAN ${i} MOTOR DE`),
)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = trackErrors(page)
await stubPlatform(page, { extraChildren })
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(800)

// 1. Tabs bar sits ABOVE the page title
const tabsBox = await page.locator('.top-nav').boundingBox()
const titleBox = await page.locator('.page-title').boundingBox()
check('tabs above the page title', tabsBox != null && titleBox != null && tabsBox.y < titleBox.y)

// 2. border-collapse: separate (sticky-border fix)
const collapse = await page
  .locator('.inventory-table')
  .evaluate((el) => getComputedStyle(el).borderCollapse)
check('border-collapse separate', collapse === 'separate', collapse)

// 3. Wheel over the table FIRST collapses the page (title scrolls away)…
const scroller = page.locator('.inventory-table-scroll')
const box = await scroller.boundingBox()
await page.mouse.move(box.x + 400, box.y + 100)
await page.mouse.wheel(0, 600)
await page.waitForTimeout(300)
const titleAfter = await page.locator('.page-title').boundingBox()
const innerTop = await scroller.evaluate((el) => el.scrollTop)
check('page collapses before rows scroll', (titleAfter == null || titleAfter.y < 0) && innerTop === 0, `titleY=${titleAfter?.y} innerTop=${innerTop}`)
const tabsAfter = await page.locator('.top-nav').boundingBox()
check(
  'tabs scroll away with the page (not sticky)',
  tabsAfter == null || tabsAfter.y + tabsAfter.height <= 0,
  JSON.stringify(tabsAfter),
)

// 4. …then further wheel scrolls the rows with the header pinned + sealed
await page.mouse.wheel(0, 2000)
await page.waitForTimeout(300)
const innerTop2 = await scroller.evaluate((el) => el.scrollTop)
check('rows scroll after collapse', innerTop2 > 0, `innerTop=${innerTop2}`)
const headBox = await page.locator('thead tr:first-child th').first().boundingBox()
const scrollBox = await scroller.boundingBox()
check('header pinned', headBox != null && Math.abs(headBox.y - scrollBox.y) < 3)
// Sub-header bottom border must sit exactly at the sticky sub-header's edge
const subHeaderSealed = await page.evaluate(() => {
  const th = document.querySelector('thead tr:nth-child(2) th')
  const scroll = document.querySelector('.inventory-table-scroll')
  if (!th || !scroll) return false
  const expectedTop = scroll.getBoundingClientRect().y + 42
  return Math.abs(th.getBoundingClientRect().y - expectedTop) < 2
})
check('sub-header sealed at 42px', subHeaderSealed)

// 5. No pagination — ALL devices render in one page; footer shows the count
const rowCount = await page.locator('tbody tr').count()
check('all rows on one page', rowCount === 34, `rows=${rowCount}`)
check('footer count visible when docked', await page.locator('.table-footer').isVisible())
const footBox = await page.locator('.table-footer').boundingBox()
check('footer within viewport', footBox != null && footBox.y + footBox.height <= 902, JSON.stringify(footBox))
// Outer scrollbar hidden
const sbHidden = await page.evaluate(() => getComputedStyle(document.querySelector('.app-shell')).scrollbarWidth === 'none')
check('outer scrollbar hidden', sbHidden)

// 6. Apply Escalation modal: no modal scrollbar; contact list scrolls itself
await scroller.evaluate((el) => (el.scrollTop = 0))
await page.getByRole('checkbox', { name: 'Select all devices on this page' }).click({ force: true })
await page.locator('.bulk-action-bar').getByRole('button', { name: 'Apply Escalation' }).click()
await page.locator('.bulk-escalation').waitFor()
const modalFits = await page.evaluate(() => {
  const body = document.querySelector('.bulk-escalation')?.closest('[class*="modal"]')
  const scrollable = [...document.querySelectorAll('[class*="modal__body"], [class*="modal-body"]')]
  const target = scrollable.find((el) => el.contains(document.querySelector('.bulk-escalation'))) ?? body
  return target ? target.scrollHeight <= target.clientHeight + 2 : false
})
check('escalation modal has no scrollbar', modalFits)
const listScrolls = await page
  .locator('.bulk-escalation .recipient-list')
  .evaluate((el) => el.scrollHeight > el.clientHeight || el.clientHeight <= 152)
check('contact list scrolls internally', listScrolls)

console.log('console errors:', JSON.stringify(errors))
await browser.close()
