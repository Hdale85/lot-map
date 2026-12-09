// A browser tab has precisely one server-issued view. The launch grant is
// single-use and is removed from history before requesting any telemetry.
export async function browserPanel(panel) {
  const launch = location.hash.slice(1)
  if (launch) history.replaceState(null, '', location.pathname)
  let key
  let navigating = false
  window.addEventListener('hashchange', () => {
    if (!location.hash) return
    navigating = true
    key = undefined
    clearTimeout(timer)
    panel.clear()
    location.reload()
  })
  let revision
  let timer
  let busy = false
  let delay = 600
  const storage = 'lot-map-view'
  const post = (path, token, extra = {}) => fetch(path, {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, ...extra }, signal: AbortSignal.timeout(8000)
  })
  function schedule(ms) {
    clearTimeout(timer)
    if (key && !busy && !document.hidden) timer = setTimeout(refresh, ms)
  }
  async function refresh() {
    if (busy || !key || document.hidden) return
    busy = true
    try {
      const res = await post('/board', key, revision ? { 'X-Lot-Map-Revision': revision } : {})
      if (navigating) return
      if (res.status === 403) {
        key = undefined
        sessionStorage.removeItem(storage)
        panel.clear()
        panel.status('This map has expired. Open Lot Map again in this chat.')
        return
      }
      if (!res.ok) throw new Error()
      const result = await res.json()
      if (navigating) return
      panel.status('')
      if (result.board) panel.update(result.board)
      revision = result.revision
      delay = result.board ? 600 : Math.min(2500, delay * 1.5)
    } catch {
      panel.status('Connection interrupted. Reopen Lot Map if Codex has restarted.')
      delay = Math.min(10000, Math.max(1000, delay * 2))
    } finally {
      busy = false
      schedule(delay)
    }
  }
  try {
    if (launch) {
      sessionStorage.removeItem(storage)
      const res = await post('/claim', launch)
      if (!res.ok) throw new Error()
      key = (await res.json()).key
      sessionStorage.setItem(storage, key)
    } else key = sessionStorage.getItem(storage)
    if (!key) throw new Error()
    document.addEventListener('visibilitychange', () => schedule(0))
    schedule(0)
  } catch {
    panel.status('Open Lot Map again in this chat to get a fresh local view.')
  }
}
