const MAX_ENTRIES = 80;
const MAX_EXTRA_OPEN_ROWS = 24;
const MAX_AGENTS = 24;
export const ACTIVITY_FRESHNESS_MS = 2 * 60 * 1_000;
const startKinds = new Set(['UserPromptSubmit', 'PreToolUse', 'PreModelRequest', 'PreCompact', 'SubagentStart', 'PermissionRequest']);

function newActor() {
  return { turns: new Map(), current: undefined, fallback: undefined };
}

function enterTurn(actor, event) {
  let turn = actor.turns.get(event.turn);
  if (!turn) {
    turn = { id: event.turn, order: event.turnOrder, started: false };
    actor.turns.set(event.turn, turn);
    if (!event.compactionModel) actor.fallback ??= turn;
  }
  if (turn.observedAt === undefined || event.observedAt - turn.observedAt >= ACTIVITY_FRESHNESS_MS) {
    // New observations after a gap cannot confirm an earlier, unmatched start.
    turn.observedSince = event.observedAt;
  }
  turn.observedAt = event.observedAt;
  if (event.compactionModel) return turn;
  const current = actor.current;
  if (event.kind === 'UserPromptSubmit') turn.admitted = true;
  if (turn.order && current?.order && turn.order > current.order) {
    actor.current = turn;
  } else if (!turn.started && startKinds.has(event.kind)) {
    turn.started = true;
    // Older/opaque turn IDs have no ordering information. A known submitted
    // turn takes priority over a first arrival with no submission observed.
    const noOrder = !turn.order || !current?.order;
    if (!current || (noOrder && !turn.terminal && (turn.admitted || !current.admitted))) actor.current = turn;
  } else if (!current && turn.order) {
    actor.current = turn;
  }
  return turn;
}

function addRow(rows, event, station, label, extras = {}) {
  const row = {
    id: `event-${event.startedId ?? event.id}`,
    station,
    label,
    from: event.actor ? 'agents' : 'core',
    startedAt: event.observedAt,
    endedAt: event.observedAt,
    status: 'ok',
    ...(event.actor ? { agentId: event.actor } : {}),
    ...extras,
  };
  rows.push({ row, turn: event.turn });
  return row;
}

function operation(rows, calls, event, station, label, begins) {
  const key = event.call
    ? `${station}:${event.actor ?? ''}:${event.turn}:${event.call}`
    : undefined;
  let record = key && calls.get(key);
  if (!record) {
    record = { row: addRow(rows, event, station, label), waits: event.waits };
    if (key) calls.set(key, record);
  }
  const { row } = record;
  if (begins && !record.began) {
    record.began = true;
    if (!record.finished) {
      row.status = 'run';
      delete row.endedAt;
    }
    row.startedAt = Math.min(row.startedAt, event.observedAt);
  }
  if (!begins && !record.finished) {
    record.finished = true;
    row.status = event.outcome === 'failed' ? 'err' : 'ok';
    if (record.began) row.endedAt = Math.max(row.startedAt, event.observedAt);
    else if (event.startedAt !== undefined) {
      row.startedAt = event.startedAt;
      row.endedAt = event.observedAt;
    } else delete row.endedAt;
    if (event.outcome === 'cancelled') row.label = `${label} cancelled`;
    else if (!event.outcome) row.label = `${label} returned`;
    return true;
  }
  return false;
}

function addUsage(total, usage) {
  for (const [field, value] of Object.entries(usage)) {
    total[field] = Math.min(Number.MAX_SAFE_INTEGER, (total[field] ?? 0) + value);
  }
}

function compactionEvent(rows, open, event) {
  const key = `${event.actor ?? ''}:${event.turn}:${event.trigger ?? ''}`;
  const label = 'Context compaction';
  if (event.kind === 'PreCompact') {
    if (open.has(key)) return;
    const row = addRow(rows, event, 'memory', label, { status: 'run' });
    delete row.endedAt;
    open.set(key, row);
    return;
  }
  const row = open.get(key);
  if (row) {
    row.status = 'ok';
    row.endedAt = Math.max(row.startedAt, event.observedAt);
    open.delete(key);
  } else {
    addRow(rows, event, 'memory', label);
  }
}

function safeParent(id, activeActors, parents) {
  const parent = parents.get(id);
  if (!parent || !activeActors.has(parent)) return;
  const visited = new Set([id]);
  for (let next = parent; next; next = parents.get(next)) {
    if (visited.has(next)) return;
    visited.add(next);
  }
  return parent;
}

/** Translate a bounded stream of already allowlisted observations into the upstream Board shape. */
export function projectBoard(events, { now = Date.now(), startedAt } = {}) {
  if (events.length === 0) return { entries: [], counts: {}, codex: { state: 'unobserved' } };

  const root = newActor();
  const agents = new Map();
  const rows = [];
  const calls = new Map();
  const compactions = new Map();
  const parents = new Map();
  const usage = {};
  let ended = false;
  let model;
  let modelOrder;
  let switchedAt;

  for (const event of events) {
    const { kind, actor, observedAt } = event;
    if (!actor && !event.compactionModel && event.model && (!event.turnOrder || !modelOrder || event.turnOrder >= modelOrder)) {
      if (event.turnOrder) modelOrder = event.turnOrder;
      if (model !== event.model) {
        if (model) switchedAt = observedAt;
        model = event.model;
      }
    }
    if (kind === 'SessionStart' || kind === 'SessionEnd') {
      if (event.source === 'compact') continue;
      ended = kind === 'SessionEnd';
      for (const activity of rows) if (activity.row.status === 'run') activity.unsettled = true;
      root.turns.clear();
      root.current = undefined;
      root.fallback = undefined;
      agents.clear();
      compactions.clear();
      continue;
    }
    if (ended) continue;

    const owner = actor ? agents.get(actor) ?? newActor() : root;
    if (actor) {
      // Keep recency order to present currently observed agents in a bounded list.
      agents.delete(actor);
      agents.set(actor, owner);
      owner.observedAt = observedAt;
    }
    const turn = enterTurn(owner, event);
    switch (kind) {
      case 'UserPromptSubmit':
        addRow(rows, event, 'you', 'Prompt submitted', { from: actor ? 'agents' : 'inbound' });
        break;
      case 'PreModelRequest':
      case 'PostModelRequest': {
        const begins = kind === 'PreModelRequest';
        const label = event.compactionModel ? 'Compaction model request' : 'Model request';
        const finished = operation(rows, calls, event, 'model', label, begins);
        if (finished && event.tokenUsage) addUsage(usage, event.tokenUsage);
        if (!event.compactionModel && (begins || finished)) turn.permission = false;
        break;
      }
      case 'PreToolUse':
      case 'PostToolUse':
        operation(rows, calls, event, event.station, event.label, kind === 'PreToolUse');
        if (event.child && actor) {
          // A relationship may be repeated by the same caller. Conflicting claims stay unlinked.
          if (!parents.has(event.child)) parents.set(event.child, actor);
          else if (parents.get(event.child) !== actor) parents.set(event.child, null);
        }
        if (kind === 'PostToolUse' && turn.permission === event.label) turn.permission = false;
        break;
      case 'PermissionRequest':
        turn.permission = event.label;
        addRow(rows, event, 'hooks', 'Approval requested', { from: 'inbound' });
        break;
      case 'PreCompact':
      case 'PostCompact':
        compactionEvent(rows, compactions, event);
        break;
      case 'SubagentStart':
        addRow(rows, event, 'agents', 'Agent started');
        break;
      case 'SubagentStop':
        turn.terminal = 'ended';
        addRow(rows, event, 'agents', 'Agent stopped');
        break;
      case 'Interrupt':
        turn.terminal = 'interrupted';
        addRow(rows, event, 'you', 'Turn interrupted', { from: 'inbound' });
        break;
      case 'Stop':
        turn.terminal ??= 'idle';
        addRow(rows, event, 'you', 'Turn stopped', { mark: 'done' });
        break;
    }
  }

  const observedAt = events.at(-1).observedAt;
  const rootTurn = root.current ?? root.fallback;
  const currentAgentTurns = new Map([...agents].map(([id, owner]) => [id, owner.current ?? owner.fallback]));
  const visibleRows = rows.filter(({ row, turn, unsettled }) => {
    if (row.status !== 'run') return true;
    if (ended || unsettled) return false;
    const current = row.agentId ? currentAgentTurns.get(row.agentId) : rootTurn;
    return current?.id === turn && !current.terminal && row.startedAt >= current.observedSince &&
      now - current.observedAt < ACTIVITY_FRESHNESS_MS;
  });
  const recentStart = Math.max(0, visibleRows.length - MAX_ENTRIES);
  const extraOpen = visibleRows.slice(0, recentStart).filter(({ row }) => row.status === 'run').slice(-MAX_EXTRA_OPEN_ROWS);
  const recent = [...extraOpen, ...visibleRows.slice(recentStart)].map(({ row }) => row);
  const counts = {};
  const faults = {};
  for (const { row } of visibleRows) {
    counts[row.station] = (counts[row.station] ?? 0) + 1;
    if (row.status === 'err') faults[row.station] = (faults[row.station] ?? 0) + 1;
  }

  const retainedAgents = new Map([...agents].slice(-MAX_AGENTS));
  const roster = [...retainedAgents].map(([id, owner]) => {
    const turn = currentAgentTurns.get(id);
    const state = turn?.terminal === 'ended' ? 'ended' : now - owner.observedAt >= ACTIVITY_FRESHNESS_MS ? 'unobserved' : 'active';
    const parentId = safeParent(id, retainedAgents, parents);
    return { id, state, ...(parentId ? { parentId } : {}) };
  });
  const waiting = rootTurn?.permission || [...calls.values()].some(({ row, waits }) =>
    waits && !row.agentId && row.status === 'run' && recent.includes(row));
  let state = rootTurn?.terminal ?? (rootTurn ? (waiting ? 'waiting' : 'active') : 'idle');
  if (ended) state = 'ended';
  else if ((state === 'active' || state === 'waiting') && now - rootTurn.observedAt >= ACTIVITY_FRESHNESS_MS) state = 'unobserved';
  return {
    entries: recent,
    counts,
    faults,
    agents: roster.filter((agent) => agent.state === 'active').map((agent) => agent.id),
    ...(model ? { model } : {}),
    ...(switchedAt ? { switchedAt } : {}),
    codex: {
      state, observedAt, ...(startedAt !== undefined ? { startedAt } : {}),
      ...(roster.length ? { agents: roster } : {}),
      ...(Object.keys(usage).length ? { tokenUsage: usage } : {}),
    },
  };
}
