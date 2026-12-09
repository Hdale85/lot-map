import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { issueLaunchTicket } from './launch-ticket.mjs'
import { browserTransport } from './browser-server.mjs'
import { readBoard } from './collector/store.mjs'

// The desktop can discover tools on a newer server and read through an older chat.
const uri = 'ui://lot-map/panel.html'
const panelUris = new Set([uri, 'ui://lot-map/panel-v2.html', 'ui://lot-map/panel-v3.html'])
const mimeType = 'text/html;profile=mcp-app'
const version = '0.1.4'
const protocols = ['2025-03-26', '2025-06-18', '2025-11-25']
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true }
const schema = properties => ({ type: 'object', properties, additionalProperties: false })
const resource = { uri, name: 'Lot Map', mimeType }
const tools = [
  { name: 'open_map', title: 'Open Lot Map', description: 'Open the activity map for this chat.',
    inputSchema: schema({}), annotations,
    _meta: { ui: { resourceUri: uri }, 'openai/ui': { entrypoints: [{ type: 'thread' }] } } },
  { name: 'open_browser_map', title: 'Open Lot Map in the chat browser', description: 'Prepare a single-use localhost link for this chat’s in-app browser panel.',
    inputSchema: schema({}), annotations: { ...annotations, idempotentHint: false } },
  { name: 'read_board', title: 'Refresh Lot Map', description: 'Read the activity board for the bound panel.',
    inputSchema: { ...schema({ binding: { type: 'string' }, revision: { type: 'string' } }), required: ['binding'] },
    annotations, _meta: { ui: { visibility: ['app'] } } }
]
const digest = value => createHash('sha256').update(value).digest('hex')
const failure = text => ({ isError: true, content: [{ type: 'text', text }] })
const rpcError = (code, message) => Object.assign(new Error(message), { code })

// An upgrade may remove this installation directory while a chat is still open.
const panelHtml = await readFile(new URL('./assets/panel.html', import.meta.url), 'utf8')
function snapshot(id, previous) {
  const board = readBoard(id)
  const revision = digest(JSON.stringify(board))
  return previous === revision ? { revision } : { revision, board }
}
const browser = browserTransport({ html: () => panelHtml, snapshot })

export async function handle(method, params = {}) {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: protocols.includes(params.protocolVersion) ? params.protocolVersion : '2025-11-25',
        capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'lot-map', version }
      }
    case 'ping': return {}
    case 'tools/list': return { tools }
    case 'resources/list': return { resources: [resource] }
    case 'resources/templates/list': return { resourceTemplates: [] }
    case 'resources/read':
      if (!panelUris.has(params.uri)) throw rpcError(-32002, 'Unknown resource')
      return { contents: [{ ...resource, uri: params.uri, text: panelHtml,
        _meta: {
          ui: { csp: { connectDomains: [], resourceDomains: [] } },
          'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen' }
        } }] }
    case 'tools/call': {
      const { name, arguments: args = {}, _meta } = params
      if (!['open_map', 'open_browser_map', 'read_board'].includes(name)) throw rpcError(-32602, 'Unknown tool')
      if (!args || typeof args !== 'object' || Array.isArray(args) ||
          Object.keys(args).some(k => name !== 'read_board' || !['revision', 'binding'].includes(k))) {
        return failure('Invalid map arguments.')
      }
      const id = _meta?.threadId
      if (typeof id !== 'string' || !uuid.test(id)) return failure('Open Lot Map from a local Codex chat with thread identity support.')
      // A consistency check, not an access token. Only the identity supplied on the
      // current host call can select a board, including after a server restart.
      if (name === 'open_browser_map') {
        const url = await browser.open(id)
        const handle = issueLaunchTicket(id, url)
        return { content: [{ type: 'text', text: handle }], structuredContent: { handle }, _meta: { url } }
      }
      const binding = digest('lot-map:thread:' + id)
      if (name === 'open_map') return {
        content: [{ type: 'text', text: 'If the map is missing, open a new tab in this chat’s right panel. Use the ••• next to Open to find the Lot Map tool.' }],
        _meta: { binding, ui: { resourceUri: uri } }
      }
      if (args.binding !== binding) return failure('This map belongs to another chat. Reopen Lot Map here.')
      return { content: [], _meta: snapshot(id, args.revision) }
    }
    default: throw rpcError(-32601, 'Method not found')
  }
}

// MCP stdio uses one UTF-8 JSON message per line. Bound even a line without a
// delimiter and respect stdout backpressure when the desktop closes mid-call.
export async function serve(input, output) {
  let tail = Buffer.alloc(0)
  let discarding = false
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    let start = 0
    while (start < bytes.length) {
      const end = bytes.indexOf(10, start)
      const part = bytes.subarray(start, end < 0 ? bytes.length : end)
      if (tail.length + part.length > 64 * 1024) { discarding = true; tail = Buffer.alloc(0) }
      if (!discarding) tail = Buffer.concat([tail, part])
      if (end < 0) break
      let reply
      let id = null
      try {
        if (discarding) throw rpcError(-32600, 'Request too large')
        let request
        try { request = JSON.parse(tail.toString()) } catch { throw rpcError(-32700, 'Invalid JSON') }
        if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') throw rpcError(-32600, 'Invalid request')
        if (Object.hasOwn(request, 'id')) {
          id = request.id
          reply = { jsonrpc: '2.0', id, result: await handle(request.method, request.params) }
        }
      } catch (e) {
        const known = typeof e.code === 'number' && e.code <= -32000 && e.code >= -32700
        reply = { jsonrpc: '2.0', id, error: { code: known ? e.code : -32603, message: known ? e.message : 'Lot Map is temporarily unavailable' } }
      }
      tail = Buffer.alloc(0)
      discarding = false
      start = end + 1
      if (reply) await new Promise((resolve, reject) => output.write(JSON.stringify(reply) + '\n', error => error ? reject(error) : resolve()))
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await serve(process.stdin, process.stdout)
}
