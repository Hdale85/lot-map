// Exercise the real collector, renderer and browser-panel transport with a
// disposable store. Each link opens once and the demo expires after 10 minutes.
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { collectHook, readBoard } from '../../codex/collector/store.mjs'
import { browserTransport } from '../../codex/browser-server.mjs'

const directory = await mkdtemp(join(tmpdir(), 'lot-map-demo-'))
const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']
const source = await readFile(new URL('../../codex/assets/panel.html', import.meta.url), 'utf8')
const pages = browserTransport({
  html: () => source.replace('<main id="lot-map">', '<p style="font:13px system-ui;text-align:center">Synthetic activity demonstration</p><main id="lot-map">'),
  snapshot(id, previous) {
    const board = readBoard(id, { dataDir: directory })
    const revision = createHash('sha256').update(JSON.stringify(board)).digest('hex')
    return previous === revision ? { revision } : { revision, board }
  },
})
let tick = 0
const emit = (id, kind, extra = {}) => collectHook({
  hook_event_name: kind, session_id: id, turn_id: 'demo-turn', ...extra,
}, { dataDir: directory })
for (const id of ids) {
  emit(id, 'SessionStart', { source: 'startup', model: 'gpt-6' })
  emit(id, 'UserPromptSubmit')
}
function next() {
  for (const [index, id] of ids.entries()) {
    emit(id, tick % 2 ? 'PostToolUse' : 'PreToolUse', {
      tool_name: index ? 'apply_patch' : 'Bash', tool_use_id: 'demo-' + Math.floor(tick / 2),
    })
  }
  tick++
}
next()
const interval = setInterval(next, 2400)
const links = []
for (const id of ids) links.push(await pages.open(id))
console.log(JSON.stringify({ links }))
async function stop() {
  clearInterval(interval)
  pages.close()
  await rm(directory, { recursive: true, force: true })
}
const timeout = setTimeout(stop, 600_000)
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { clearTimeout(timeout); void stop() })
