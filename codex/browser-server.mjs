// Optional in-app browser transport for desktops that do not surface local
// MCP Apps. The MCP server owns this listener and its in-memory grants.
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'

const minute = 60_000
const secret = () => randomBytes(32).toString('base64url')
export function browserTransport({ html, snapshot, now = Date.now }) {
  const claims = new Map()
  const views = new Map()
  let listener
  let starting
  let origin
  let sweepTimer
  function expire(closeIdle = true) {
    for (const table of [claims, views]) {
      for (const [token, grant] of table) if (grant.until <= now()) table.delete(token)
    }
    if (closeIdle && !claims.size && !views.size && listener) close()
  }
  function close() {
    clearInterval(sweepTimer)
    claims.clear()
    views.clear()
    listener?.close()
    listener = undefined
    starting = undefined
  }
  async function route(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    const end = (status, type = 'text/plain', body = '') => {
      res.writeHead(status, { 'Content-Type': type })
      res.end(body)
    }
    if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) return end(403)
    if (req.method === 'GET' && req.url === '/') return end(200, 'text/html; charset=utf-8', await html())
    if (req.method !== 'POST' || req.headers.origin !== origin) return end(403)
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')?.[1]
    if (req.url === '/claim') {
      const claim = claims.get(token)
      if (!claim || claim.until <= now()) return end(403)
      claims.delete(token)
      const key = secret()
      views.set(key, { id: claim.id, until: now() + 120 * minute })
      return end(200, 'application/json', JSON.stringify({ key }))
    }
    const view = views.get(token)
    if (req.url !== '/board' || !view || view.until <= now()) return end(403)
    view.until = now() + 120 * minute
    const result = snapshot(view.id, req.headers['x-lot-map-revision'])
    end(200, 'application/json', JSON.stringify(result))
  }
  async function open(id) {
    expire(false)
    if (!starting) {
      listener = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => {
        route(req, res).catch(() => { if (!res.headersSent) res.writeHead(503); res.end() })
      })
      listener.maxConnections = 96
      listener.keepAliveTimeout = 1000
      starting = new Promise((resolve, reject) => {
        listener.once('error', reject)
        listener.listen(0, '127.0.0.1', () => {
          origin = 'http://127.0.0.1:' + listener.address().port
          listener.unref()
          sweepTimer = setInterval(() => expire(), minute)
          sweepTimer.unref()
          resolve()
        })
      })
    }
    try { await starting } catch (error) { close(); throw error }
    if (claims.size + views.size >= 128) throw new Error('Too many open maps')
    const token = secret()
    claims.set(token, { id, until: now() + minute })
    return origin + '/#' + token
  }
  return { open, close }
}
