import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { browserTransport } from '../browser-server.mjs'
import { buildPanelHtml } from './build.mjs'

const entry = fileURLToPath(new URL('../panel.mjs', import.meta.url))
const host = 'https://lot-map.test'
let browser
let html

before(async () => {
  html = await buildPanelHtml(entry)
  browser = await chromium.launch({ channel: process.env.LOT_MAP_TEST_BROWSER_CHANNEL || undefined })
})
after(async () => { await browser?.close() })

function board(label) {
  const time = Date.now()
  return {
    entries: [{ id: 'fixture', station: 'files', label, from: 'core', startedAt: time - 1, endedAt: time, status: 'ok' }],
    counts: { files: 1 },
    codex: { state: 'idle' },
  }
}

async function openBridge(page, hostContext = { theme: 'dark' }) {
  await page.route(`${host}/panel`, route => route.fulfill({ contentType: 'text/html', body: html }))
  await page.route(`${host}/`, route => route.fulfill({ contentType: 'text/html', body: `
    <iframe name="map"></iframe>
    <script>
      const map = document.querySelector('iframe');
      window.messages = [];
      window.send = (message) => map.contentWindow.postMessage({ jsonrpc: '2.0', ...message }, '*');
      window.addEventListener('message', (event) => {
        if (event.source !== map.contentWindow) return;
        const message = event.data;
        window.messages.push(message);
        if (message.method === 'ui/initialize') {
          window.send({ id: message.id, result: { hostContext: ${JSON.stringify(hostContext)} } });
        } else if (message.method === 'ui/request-display-mode') {
          window.send({ id: message.id, error: { code: -32601, message: 'Mode switch declined' } });
        }
      });
      map.src = '/panel';
    </script>
  ` }))
  await page.goto(host)
  await page.waitForFunction(() => window.messages.some(message => message.method === 'ui/notifications/initialized'))
  const modes = await page.evaluate(() => window.messages.find(message => message.method === 'ui/initialize').params.appCapabilities.availableDisplayModes)
  assert.deepEqual(modes, ['inline', 'fullscreen'])
  return page.frame({ name: 'map' })
}

async function bind(page, binding) {
  await page.evaluate(value => {
    window.send({ method: 'ui/notifications/tool-result', params: { _meta: { binding: value } } })
  }, binding)
}

async function nextRead(page, binding, index = 0) {
  const message = await page.waitForFunction(({ binding, index }) => window.messages.filter(message =>
    message.method === 'tools/call' && message.params.name === 'read_board' && message.params.arguments.binding === binding
  )[index], { binding, index }, { timeout: 5000 })
  return message.jsonValue()
}

async function reply(page, message, revision, label) {
  await page.evaluate(data => window.send(data), {
    id: message.id,
    result: { _meta: { revision, board: board(label) } },
  })
}

test('a native card requests the side panel once when offered and still renders if declined', async () => {
  for (const [mode, available, expected] of [
    ['inline', ['inline', 'fullscreen'], 1],
    ['inline', ['inline'], 0],
    ['fullscreen', ['inline', 'fullscreen'], 0],
  ]) {
    const page = await browser.newPage()
    try {
      const map = await openBridge(page, { displayMode: mode, availableDisplayModes: available })
      await bind(page, 'fixture')
      await reply(page, await nextRead(page, 'fixture'), 'revision', 'Native fixture')
      await map.getByText('Native fixture', { exact: true }).waitFor()
      const requests = await page.evaluate(() => window.messages.filter(m => m.method === 'ui/request-display-mode').map(m => m.params.mode))
      assert.deepEqual(requests, expected ? ['fullscreen'] : [])
    } finally {
      await page.close()
    }
  }
})

test('a revoked bridge binding cannot display an in-flight board or pass its revision to a new chat', async () => {
  const page = await browser.newPage()
  try {
    const map = await openBridge(page)
    await bind(page, 'fixture-a')
    const initialRead = await nextRead(page, 'fixture-a')
    await reply(page, initialRead, 'revision-a', 'Initial fixture A')
    await map.getByText('Initial fixture A', { exact: true }).waitFor()

    const delayedRead = await nextRead(page, 'fixture-a', 1)
    assert.equal(delayedRead.params.arguments.revision, 'revision-a')
    await bind(page, null)
    await map.getByText('Initial fixture A', { exact: true }).waitFor({ state: 'detached' })

    await map.evaluate(() => {
      window.renderedLateBoard = false
      new MutationObserver(() => {
        window.renderedLateBoard ||= document.getElementById('lot-map').textContent.includes('Late fixture A')
      }).observe(document.getElementById('lot-map'), { childList: true, subtree: true })
    })
    await bind(page, 'fixture-b')
    await reply(page, delayedRead, 'delayed-revision-a', 'Late fixture A')

    const newRead = await nextRead(page, 'fixture-b')
    assert.equal(await map.evaluate(() => window.renderedLateBoard), false)
    assert.equal(newRead.params.arguments.revision, undefined)
    await reply(page, newRead, 'revision-b', 'Fixture B')
    await map.getByText('Fixture B', { exact: true }).waitFor()

    await page.evaluate(() => window.send({ id: 9999, method: 'ui/resource-teardown' }))
    await page.waitForFunction(() => window.messages.some(message => message.id === 9999 && message.result))
    assert.equal(await map.locator('#lot-map').textContent(), '')
  } finally {
    await page.close()
  }
})

test('browser launch grants are single-use and keep isolated boards across reload and expiry', async () => {
  let now = Date.now()
  const fixtures = new Map([['a', board('Browser fixture A')], ['b', board('Browser fixture B')]])
  const transport = browserTransport({
    html: () => html,
    snapshot: (id, previous) => previous === id ? { revision: id } : { revision: id, board: fixtures.get(id) },
    now: () => now,
  })
  const context = await browser.newContext()
  try {
    const launchA = await transport.open('a')
    const launchB = await transport.open('b')
    const pageA = await context.newPage()
    const pageB = await context.newPage()

    async function checkBoard(page, label, other) {
      await page.bringToFront()
      await page.getByText(label, { exact: true }).waitFor({ timeout: 5000 })
      assert.equal(await page.getByText(other, { exact: true }).count(), 0)
      assert.equal(new URL(page.url()).hash, '')
    }

    await pageA.goto(launchA)
    await checkBoard(pageA, 'Browser fixture A', 'Browser fixture B')
    await pageB.goto(launchB)
    await checkBoard(pageB, 'Browser fixture B', 'Browser fixture A')

    await pageA.reload()
    await checkBoard(pageA, 'Browser fixture A', 'Browser fixture B')
    await pageB.reload()
    await checkBoard(pageB, 'Browser fixture B', 'Browser fixture A')

    const usedLaunch = await context.newPage()
    await usedLaunch.goto(launchA)
    await usedLaunch.getByRole('status').filter({ hasText: 'get a fresh local view' }).waitFor({ timeout: 5000 })
    assert.equal(await usedLaunch.getByText('Browser fixture A', { exact: true }).count(), 0)

    await pageA.goto(await transport.open('b'))
    await checkBoard(pageA, 'Browser fixture B', 'Browser fixture A')

    now += 121 * 60_000
    await pageA.bringToFront()
    await pageA.getByRole('status').filter({ hasText: 'This map has expired' }).waitFor({ timeout: 5000 })
    assert.equal(await pageA.getByText('Browser fixture B', { exact: true }).count(), 0)
    const invalidKey = await pageA.evaluate(() => sessionStorage.getItem('lot-map-view'))
    assert.equal(invalidKey, null)
  } finally {
    await context.close()
    transport.close()
  }
})
