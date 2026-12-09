import { browserPanel } from './browser-client.mjs'
import { mountPanel } from './ui/panel.ts'

const panel = mountPanel(document.getElementById('lot-map'))
const pending = new Map()
let serial = 0
let binding
let generation = 0
let revision
let timer
let delay = 600
let busy = false
let closed = false
let ready = false

function send(message) {
  window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*')
}
function request(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++serial
    const timeout = setTimeout(() => {
      pending.delete(id)
      reject(new Error('Codex did not respond.'))
    }, 8000)
    pending.set(id, result => {
      clearTimeout(timeout)
      if (result.error) reject(new Error('The desktop bridge could not complete the request.'))
      else resolve(result.result)
    })
    send({ id, method, params })
  })
}

function schedule(ms = 0) {
  clearTimeout(timer)
  if (ready && binding && !closed && !document.hidden && !busy) timer = setTimeout(refresh, ms)
}

async function refresh() {
  if (closed || busy || document.hidden || !binding) return
  busy = true
  const requestedGeneration = generation
  try {
    const result = await request('tools/call', { name: 'read_board', arguments: { binding, ...(revision && { revision }) } })
    if (closed || requestedGeneration !== generation) return
    if (result?.isError || !result?._meta?.revision) {
      panel.clear()
      panel.status('Codex could not verify this chat. Reopen Lot Map in its side panel.')
      binding = undefined
      revision = undefined
      generation++
      return
    }
    if (result._meta.board) {
      panel.status('')
      panel.update(result._meta.board)
      delay = 600
    } else {
      delay = Math.min(2500, delay * 1.5)
    }
    revision = result._meta.revision
  } catch {
    if (closed || requestedGeneration !== generation) return
    panel.status('Connection interrupted. Reconnecting to Codex…')
    revision = undefined
    delay = Math.min(10000, Math.max(1000, delay * 2))
  } finally {
    busy = false
    schedule(requestedGeneration === generation ? delay : 0)
  }
}
function dispose() {
  closed = true
  clearTimeout(timer)
  panel.dispose()
  for (const finish of pending.values()) finish({ error: true })
  pending.clear()
  window.removeEventListener('message', receive)
}
function receive(event) {
  const msg = event.data
  if (event.source !== window.parent || !msg || msg.jsonrpc !== '2.0') return
  if (msg.method === 'ui/resource-teardown') {
    send({ id: msg.id, result: {} })
    dispose()
  } else if (msg.method === 'ui/notifications/tool-result') {
    const next = msg.params?._meta?.binding
    if (typeof next === 'string' && (!binding || binding === next)) {
      if (binding !== next) {
        generation++
        revision = undefined
        delay = 600
      }
      binding = next
      schedule()
    } else {
      generation++
      revision = undefined
      binding = undefined
      panel.clear()
      panel.status('This panel could not bind to its chat. Reopen Lot Map from the chat.')
    }
  } else if (msg.method === 'ui/notifications/host-context-changed') {
    applyTheme(msg.params)
  } else if (pending.has(msg.id) && !msg.method) {
    const finish = pending.get(msg.id)
    pending.delete(msg.id)
    finish(msg)
  }
}
function applyTheme(context) {
  if (['dark', 'light'].includes(context?.theme)) panel.setTheme(context.theme)
}

async function initialize() {
  try {
    const host = await request('ui/initialize', {
      protocolVersion: '2026-01-26',
      appInfo: { name: 'Lot Map', version: '0.1.2' },
      appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] }
    })
    applyTheme(host?.hostContext)
    ready = true
    send({ method: 'ui/notifications/initialized', params: {} })
    const context = host?.hostContext
    if (context?.displayMode === 'inline' && context.availableDisplayModes?.includes('fullscreen')) {
      // Ask once at initialization. The host may keep the card inline.
      void request('ui/request-display-mode', { mode: 'fullscreen' }).catch(() => {})
    }
    if (!binding) panel.status('Waiting for Codex to identify this chat…')
    schedule()
  } catch {
    if (!closed) panel.status('Open Lot Map in the side panel of a local Codex chat.')
  }
}
panel.status('Connecting to this chat…')
if (window.parent === window && location.protocol === 'http:' && location.hostname === '127.0.0.1') {
  void browserPanel(panel)
} else {
  window.addEventListener('message', receive)
  document.addEventListener('visibilitychange', () => schedule())
  void initialize()
}
