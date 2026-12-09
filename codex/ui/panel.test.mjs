import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { buildPanelHtml } from './build.mjs'
import { previewBoard } from '../../docs/codex-preview-fixture.mjs'

const entry = fileURLToPath(new URL('../../docs/codex-demo.mjs', import.meta.url))
const now = new Date('2026-01-01T00:00:00Z')
let browser
let html

before(async () => {
  html = await buildPanelHtml(entry)
  browser = await chromium.launch({ channel: process.env.LOT_MAP_TEST_BROWSER_CHANNEL || undefined })
})
after(async () => { await browser?.close() })

async function openPanel(options) {
  const page = await browser.newPage(options)
  await page.clock.install({ time: now.getTime() - 10_000 })
  await page.clock.pauseAt(now)
  await page.route('**/*', (route) => route.abort())
  await page.setContent(html)
  return page
}

test('renders the upstream map, session data and folded activity in a narrow panel', async () => {
  const page = await openPanel({ viewport: { width: 285, height: 770 }, colorScheme: 'light' })
  try {
    assert.match(await page.locator('.lot-map-board').getAttribute('aria-label'), /Files.*73%/)
    assert.equal(await page.locator('svg').getAttribute('viewBox'), '0 0 460 430')
    assert.equal(await page.locator('svg rect').first().getAttribute('fill'), '#f5f2ea')
    assert.ok(await page.locator('svg animateMotion').count() > 0)
    const failure = page.locator('.lot-map-log li[data-state="err"]')
    assert.equal(await failure.locator('.lot-map-label').textContent(), 'Preview check')
    assert.equal(await failure.locator('time').textContent(), '1.7 s')
    assert.match(await page.locator('.lot-map-meta').innerText(), /29k tokens/)
    await page.getByText('2 active · 2 agents').click()
    assert.equal(await page.locator('.lot-map-agents li').last().textContent(), 'Agent 1 › Agent 2 · Active')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 285)
    await page.evaluate(() => window.lotMapDemo.panel.setTheme('dark'))
    assert.equal(await page.locator('svg rect').first().getAttribute('fill'), '#0a0c11')
  } finally {
    await page.close()
  }
})

test('live durations and metadata updates keep the SVG animation timeline', async () => {
  const page = await openPanel({ colorScheme: 'dark' })
  try {
    const running = page.locator('.lot-map-log li[data-state="run"] time').first()
    const initialTime = await running.textContent()
    await page.evaluate(() => { window.originalMap = document.querySelector('svg') })
    await page.clock.fastForward(4000)
    assert.notEqual(await running.textContent(), initialTime)
    await page.evaluate(() => {
      const { board, panel } = window.lotMapDemo
      panel.update(structuredClone(board))
      panel.update({ ...board, codex: { ...board.codex, state: 'waiting', observedAt: Date.now() } })
    })
    assert.match(await page.locator('.lot-map-now [role="status"]').textContent(), /^Waiting · Files/)
    assert.equal(await page.evaluate(() => window.originalMap === document.querySelector('svg')), true)
  } finally {
    await page.close()
  }
})

test('a visible panel expires a silent snapshot and resumes on fresh events', async () => {
  const page = await openPanel({ colorScheme: 'dark' })
  try {
    const running = page.locator('.lot-map-log li[data-state="run"]')
    const status = page.locator('.lot-map-now [role="status"]')
    assert.ok(await running.count() > 0)
    await page.clock.fastForward(121000)
    assert.equal(await running.count(), 0)
    assert.match(await status.textContent(), /Activity unconfirmed · Last update/)
    assert.ok(await page.locator('.lot-map-log li').count() > 0)
    const frozen = await page.locator('.lot-map-meta').innerText()
    await page.clock.fastForward(60000)
    assert.equal(await page.locator('.lot-map-meta').innerText(), frozen)
    await page.evaluate(() => {
      const { board, panel } = window.lotMapDemo
      panel.update({ ...board, codex: { ...board.codex, observedAt: Date.now() } })
    })
    assert.ok(await running.count() > 0)
    assert.doesNotMatch(await status.textContent(), /unconfirmed/)
  } finally {
    await page.close()
  }
})

test('keeps old activity out of a cleared panel and renders labels as text', async () => {
  const page = await openPanel({ reducedMotion: 'reduce' })
  try {
    assert.equal(await page.locator('svg animateMotion, svg animateTransform').count(), 0)
    await page.getByRole('button', { name: 'Pause motion' }).click()
    assert.equal(await page.locator('svg').evaluate(svg => svg.animationsPaused()), true)
    await page.getByRole('button', { name: 'Resume motion' }).click()
    assert.equal(await page.locator('svg').evaluate(svg => svg.animationsPaused()), false)
    await page.evaluate(() => {
      const { board, panel } = window.lotMapDemo
      panel.clear()
      panel.status('Switching conversation')
      window.cleared = !document.querySelector('#lot-map').textContent.includes('Review example') &&
        document.querySelectorAll('.lot-map-board svg, .lot-map-log li, .lot-map-agents li').length === 0 &&
        !document.querySelector('.lot-map-board').hasAttribute('aria-label')
      const mock = '<em>Untrusted label</em>'
      panel.update({
        entries: [{ ...board.entries[0], label: mock }],
        counts: { you: 1 },
        model: mock,
        codex: { state: 'idle' },
      })
    })
    assert.equal(await page.evaluate(() => window.cleared), true)
    assert.equal(await page.locator('em').count(), 0)
    assert.equal(await page.locator('.lot-map-label').textContent(), '<em>Untrusted label</em>')
  } finally {
    await page.close()
  }
})

test('the synthetic panel bundle is deterministic and can reproduce the documentation screenshot', async () => {
  assert.equal(await buildPanelHtml(entry), html)
  assert.match(html, /Copyright \(c\) 2026 Aleksei Volodin/)
  if (!process.env.LOT_MAP_SCREENSHOT) return

  const page = await openPanel({ viewport: { width: 432, height: 755 }, colorScheme: 'dark', deviceScaleFactor: 2 })
  try {
    await page.evaluate(board => window.lotMapDemo.panel.update(board), previewBoard(now.getTime()))
    assert.doesNotMatch(await page.locator('.lot-map-board').getAttribute('aria-label'), /%/)
    await page.locator('svg').evaluate(svg => {
      svg.pauseAnimations()
      svg.setCurrentTime(0.23)
    })
    await page.locator('#lot-map').screenshot({ path: resolve(process.env.LOT_MAP_SCREENSHOT) })
  } finally {
    await page.close()
  }
})
