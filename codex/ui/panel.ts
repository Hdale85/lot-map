import { formatMs, formatTokens } from '../../hooks/classify'
import { drawMap } from '../../hooks/draw'
import { describeNow, foldRows, nowParts } from '../../hooks/feed'
import type { Row } from '../../hooks/feed'
import { setupFrom } from '../../hooks/setup'
import type { Board } from '../../types'
import { ACTIVITY_FRESHNESS_MS } from '../collector/board.mjs'

const SESSION_STATES = {
  unobserved: 'No activity observed',
  idle: 'Idle',
  active: 'Active',
  waiting: 'Waiting',
  interrupted: 'Interrupted',
  failed: 'Failed',
  ended: 'Session ended',
} as const

const AGENT_STATES = { active: 'Active', idle: 'Idle', ended: 'Ended', unobserved: 'Activity unconfirmed' } as const
const number = new Intl.NumberFormat()
type Agent = { id: string; parentId?: string; state: keyof typeof AGENT_STATES }
type Usage = Partial<Record<'totalTokens' | 'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'reasoningOutputTokens', number>>

export type PanelBoard = Board & {
  codex?: {
    state: keyof typeof SESSION_STATES
    observedAt?: number
    startedAt?: number
    agents?: Agent[]
    tokenUsage?: Usage
  }
}

/** Mount the conversation's map. The host supplies only that conversation's board. */
export function mountPanel(root: HTMLElement) {
  const doc = root.ownerDocument
  const win = doc.defaultView!
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)')
  const light = win.matchMedia('(prefers-color-scheme: light)')
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string) => {
    const node = doc.createElement(tag)
    if (className) node.className = className
    return node
  }

  const connection = make('div', 'lot-map-status')
  connection.setAttribute('role', 'status')
  connection.hidden = true
  const content = make('section')
  content.setAttribute('aria-label', 'Lot Map')
  content.hidden = true
  const map = make('div', 'lot-map-board')
  map.setAttribute('role', 'img')
  const nowLine = make('div', 'lot-map-now')
  const current = make('div')
  current.setAttribute('role', 'status')
  const motion = make('button', 'lot-map-motion')
  motion.type = 'button'
  motion.setAttribute('aria-controls', 'lot-map-board')
  map.id = 'lot-map-board'
  nowLine.append(current, motion)
  const meta = make('div', 'lot-map-meta')
  const sessionTime = make('span')
  const usage = make('span')
  meta.append(sessionTime, usage)
  const agents = make('details', 'lot-map-agents')
  const agentSummary = make('summary')
  const agentRows = make('ul')
  agents.append(agentSummary, agentRows)
  const feed = make('ol', 'lot-map-log')
  feed.setAttribute('aria-label', 'Recent activity')
  const empty = make('p', 'lot-map-empty')
  content.append(map, nowLine, meta, agents, feed, empty)
  root.classList.add('lot-map')
  root.replaceChildren(connection, content)

  let board: PanelBoard | undefined
  let fingerprint: string | undefined
  let drawing: string | undefined
  let drawnAt = 0
  let timer: number | undefined
  let freshnessTimer: number | undefined
  let paused = false
  let hostTheme: 'dark' | 'light' | undefined
  let liveRows: Array<{ node: HTMLElement; startedAt: number }> = []
  const t = setupFrom().t

  function renderMap() {
    if (!board) return
    const theme = hostTheme ?? (light.matches ? 'light' : 'dark')
    root.style.colorScheme = theme
    const setup = setupFrom({ coreName: 'CODEX', motion: paused || reduced.matches ? 'reduced' : 'full', theme, contextCost: true })
    const { codex: _codex, ...visual } = board
    const key = JSON.stringify([theme, setup.motion, paused, visual])
    if (key !== drawing) {
      drawing = key
      drawnAt = Date.now()
      // drawMap owns the SVG markup and escapes user-visible names. Feed text uses textContent below.
      map.innerHTML = drawMap(visual, drawnAt, setup)
    }
    const description = board.codex?.state === 'unobserved' && board.codex.observedAt !== undefined && !board.entries.some(row => row.status === 'run')
      ? 'Activity unconfirmed' : describeNow(board, t)
    map.setAttribute('aria-label', `${t.title}. ${description}`)
    motion.textContent = paused ? 'Resume motion' : 'Pause motion'
    syncVisibility()
  }

  function drawRow({ entry, times, tookMs, tokens, isShared }: Row) {
    const row = make('li')
    const state = entry.mark === 'switch' ? 'switch' : entry.status
    row.dataset.state = state
    const mark = make('span')
    mark.textContent = { switch: '◆', run: '●', ok: '·', err: '✕', block: '✕' }[state]
    mark.setAttribute('aria-label', { switch: 'Model changed', run: 'Running', ok: 'Completed', err: 'Failed', block: 'Blocked' }[state])
    mark.setAttribute('role', 'img')
    const station = make('span')
    station.textContent = t.stations[entry.station]
    const label = make('span', 'lot-map-label')
    label.textContent = `${entry.label}${times > 1 ? ` +${times - 1}` : ''}`
    const time = make('time')
    if (entry.status === 'run') liveRows.push({ node: time, startedAt: entry.startedAt })
    else time.textContent = tookMs > 0 ? formatMs(tookMs, t) : '—'
    if (tokens !== undefined && entry.status !== 'run') {
      time.textContent += ` ${isShared ? '~' : ''}+${formatTokens(tokens)}`
      time.title = 'Context tokens added'
    }
    row.append(mark, station, label, time)
    return row
  }

  function renderDetails() {
    const codex = board?.codex
    const figures = codex?.tokenUsage
    const parts = ([
      ['inputTokens', 'input'], ['cachedInputTokens', 'cached input'],
      ['outputTokens', 'output'], ['reasoningOutputTokens', 'reasoning output'],
    ] as const).flatMap(([key, label]) => figures?.[key] === undefined ? [] : [`${number.format(figures[key])} ${label}`])
    usage.textContent = figures?.totalTokens === undefined ? parts.join(' · ') : `${formatTokens(figures.totalTokens)} tokens observed`
    usage.title = (figures?.totalTokens === undefined ? parts : [`${number.format(figures.totalTokens)} total`, ...parts]).join(' · ')
    if (usage.title) usage.title += ' · Observed model requests in retained activity'
    usage.hidden = usage.textContent === ''
    meta.hidden = codex?.startedAt === undefined && usage.hidden

    const crew = codex?.agents ?? []
    const names = new Map(crew.map((agent, index) => [agent.id, `Agent ${index + 1}`]))
    const active = crew.filter(agent => agent.state === 'active').length
    agents.hidden = crew.length === 0
    agentSummary.textContent = `${active} active · ${crew.length} ${crew.length === 1 ? 'agent' : 'agents'}`
    agentRows.replaceChildren(...crew.map(agent => {
      const item = make('li')
      const parent = agent.parentId === undefined ? undefined : names.get(agent.parentId)
      item.textContent = `${parent === undefined ? '' : `${parent} › `}${names.get(agent.id)} · ${AGENT_STATES[agent.state]}`
      return item
    }))
  }

  function drawTimes() {
    const now = Date.now()
    const elapsed = (startedAt: number, endedAt = now) => endedAt > startedAt ? formatMs(endedAt - startedAt, t) : t.ms(0)
    for (const { node, startedAt } of liveRows) node.textContent = elapsed(startedAt)
    const codex = board?.codex
    sessionTime.hidden = codex?.startedAt === undefined
    if (codex?.startedAt !== undefined) {
      const running = codex.state === 'active' || codex.state === 'waiting'
      sessionTime.textContent = running || codex.observedAt !== undefined ? `${elapsed(codex.startedAt, running ? now : codex.observedAt)} observed` : ''
      sessionTime.title = 'Observed session time'
    }
  }

  function syncVisibility() {
    const svg = map.firstElementChild as SVGSVGElement | null
    if (doc.hidden || paused) svg?.pauseAnimations?.()
    else if (svg?.animationsPaused?.()) {
      // Use the elapsed wall time so a completed pulse won't linger when the view reappears.
      svg.setCurrentTime((Date.now() - drawnAt) / 1000)
      svg.unpauseAnimations()
    }
    if (timer !== undefined) win.clearInterval(timer)
    timer = undefined
    if (doc.hidden || !board) return
    drawTimes()
    const { codex } = board
    if (liveRows.length > 0 || (codex?.startedAt !== undefined && (codex.state === 'active' || codex.state === 'waiting'))) {
      timer = win.setInterval(drawTimes, 1000)
    }
  }

  function toggleMotion() {
    paused = !paused
    renderMap()
  }

  motion.addEventListener('click', toggleMotion)
  doc.addEventListener('visibilitychange', syncVisibility)
  reduced.addEventListener('change', renderMap)
  light.addEventListener('change', renderMap)

  const clear = () => {
    win.clearTimeout(freshnessTimer)
    board = undefined
    fingerprint = undefined
    drawing = undefined
    liveRows = []
    content.hidden = true
    agents.open = false
    map.replaceChildren()
    map.removeAttribute('aria-label')
    current.replaceChildren()
    sessionTime.replaceChildren()
    usage.replaceChildren()
    usage.removeAttribute('title')
    feed.replaceChildren()
    agentSummary.replaceChildren()
    agentRows.replaceChildren()
    syncVisibility()
  }

  function update(next: PanelBoard) {
    const meta = next.codex
    const pending = meta?.state === 'active' || meta?.state === 'waiting'
    const hasLiveActivity = pending || next.entries.some(row => row.status === 'run') || meta?.agents?.some(a => a.state === 'active')
    const expiresAt = meta?.observedAt !== undefined && hasLiveActivity ? meta.observedAt + ACTIVITY_FRESHNESS_MS : undefined
    const remaining = expiresAt === undefined ? undefined : expiresAt - Date.now()
    if (remaining !== undefined && remaining <= 0 && meta) {
      // A disconnected host can leave the last snapshot on screen indefinitely.
      next = {
        ...next, entries: next.entries.filter(row => row.status !== 'run'), agents: [],
        codex: { ...meta, state: pending ? 'unobserved' : meta.state,
          agents: meta.agents?.map(a => a.state === 'active' ? { ...a, state: 'unobserved' } : a) },
      }
    }
    const key = JSON.stringify(next)
    if (key === fingerprint) return
    win.clearTimeout(freshnessTimer)
    if (remaining !== undefined && remaining > 0) freshnessTimer = win.setTimeout(() => update(next), remaining)
    fingerprint = key
    board = next
    content.hidden = false
    const now = nowParts(next, t).what
    const codex = next.codex
    let state: string | undefined = codex && SESSION_STATES[codex.state]
    if (codex?.state === 'unobserved' && codex.observedAt !== undefined) {
      state = `Activity unconfirmed · Last update ${new Date(codex.observedAt).toLocaleTimeString()}`
    }
    current.textContent = now === t.idle ? state ?? now : state && codex?.state !== 'active' ? `${state} · ${now}` : now
    liveRows = []
    const rows = foldRows(next.entries, undefined, true).map(drawRow)
    feed.replaceChildren(...rows)
    feed.hidden = rows.length === 0
    empty.hidden = rows.length > 0 || (codex?.state === 'unobserved' && codex.observedAt !== undefined)
    empty.textContent = t.nothingYet
    renderDetails()
    renderMap()
  }

  return {
    update,
    status(message: string) {
      connection.textContent = message
      connection.hidden = message === ''
    },
    setTheme(theme: 'dark' | 'light' | undefined) {
      if (hostTheme === theme) return
      hostTheme = theme
      renderMap()
    },
    clear,
    dispose() {
      clear()
      motion.removeEventListener('click', toggleMotion)
      doc.removeEventListener('visibilitychange', syncVisibility)
      reduced.removeEventListener('change', renderMap)
      light.removeEventListener('change', renderMap)
      root.classList.remove('lot-map')
      root.style.removeProperty('color-scheme')
      root.replaceChildren()
    },
  }
}
