import { createHash } from 'node:crypto';

const events = new Set([
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Interrupt', 'Stop',
  'PreModelRequest', 'PostModelRequest', 'PreToolUse', 'PostToolUse',
  'PermissionRequest', 'PreCompact', 'PostCompact', 'SubagentStart', 'SubagentStop',
]);
const tools = new Map([
  ['Bash', ['shell', 'Shell command']],
  ['apply_patch', ['files', 'Apply patch']],
  ['spawn_agent', ['agents', 'Spawn agent']],
  ['wait_agent', ['agents', 'Wait for agents', true]],
  ['wait', ['agents', 'Wait for agents', true]],
  ['close_agent', ['agents', 'Close agent']],
  ['resume_agent', ['agents', 'Resume agent']],
  ['send_input', ['agents', 'Send input to agent']],
  ['list_agents', ['agents', 'List agents']],
  ['update_plan', ['you', 'Update plan']],
  ['request_user_input', ['you', 'Request user input', true]],
  ['tool_search', ['skills', 'Find tools']],
  ['list_mcp_resources', ['web', 'List MCP resources']],
  ['list_mcp_resource_templates', ['web', 'List MCP resource templates']],
  ['read_mcp_resource', ['web', 'Read MCP resource']],
]);
const agentNamespaces = [
  'multi_agent_v1', 'multi_agent_v1.', 'multi_agent_v1__',
  'collaboration', 'collaboration.', 'collaboration__',
];
const scopes = new Map([
  ['input_tokens', 'inputTokens'],
  ['cached_input_tokens', 'cachedInputTokens'],
  ['cache_write_input_tokens', 'cacheWriteInputTokens'],
  ['output_tokens', 'outputTokens'],
  ['reasoning_output_tokens', 'reasoningOutputTokens'],
  ['total_tokens', 'totalTokens'],
]);
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const uuidV7Pattern = /^([0-9a-f]{8})-([0-9a-f]{4})-7([0-9a-f]{3})-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const knownModel = /^(?:gpt-[0-9](?:\.[0-9]{1,2}){0,2}|o[1345]|codex)(?:-(?:codex|mini|nano|spark|pro|preview|sol|astra|terra|luna)){0,4}(?:-\d{4}-\d{2}-\d{2})?$/;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = (value) => typeof value === 'string' && idPattern.test(value);
const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const sessionKey = (id) => isId(id) ? hash('session', id) : undefined;
const identifier = (session, value) => isId(value) ? hash(session, value).slice(0, 32) : undefined;

function toolDetails(name) {
  if (typeof name !== 'string') return ['shell', 'Tool'];
  if (tools.has(name)) return tools.get(name);
  if (name.startsWith('mcp__')) return ['web', 'MCP tool'];
  const prefix = agentNamespaces.find((namespace) => name.startsWith(namespace) && tools.get(name.slice(namespace.length))?.[0] === 'agents');
  return prefix ? tools.get(name.slice(prefix.length)) : ['shell', 'Tool'];
}

function readTokenUsage(data) {
  if (!isRecord(data)) return;
  const usage = {};
  for (const [source, target] of scopes) {
    if (Number.isSafeInteger(data[source]) && data[source] >= 0) usage[target] = data[source];
  }
  return Object.keys(usage).length ? usage : undefined;
}

function readLegacySpawnId(data) {
  // The native v1 tool returns this JSON inside a string. The task name in the
  // v2 response is user/model-controlled and must never be used as a thread ID.
  if (typeof data !== 'string' || data.length > 512) return;
  try {
    const result = JSON.parse(data);
    if (!isRecord(result) || !Object.keys(result).every((key) => key === 'agent_id' || key === 'nickname')) return;
    if (typeof result.agent_id === 'string' && uuidPattern.test(result.agent_id)) return result.agent_id;
  } catch {
    // An unstructured tool response cannot establish a relationship.
  }
}

// Normalize only the lifecycle fields we use. The wire object never reaches the store or UI.
export function normalizeHook(data, observedAt) {
  if (!isRecord(data) || !events.has(data.hook_event_name) || !Number.isSafeInteger(observedAt) || observedAt < 0) return;
  const session = sessionKey(data.session_id);
  if (!session) return;
  const kind = data.hook_event_name;
  const event = { session, kind, observedAt };
  const model = data.model;
  if (typeof model === 'string' && knownModel.test(model)) event.model = model;
  if (kind === 'SessionStart') {
    if (['startup', 'resume', 'clear', 'compact', 'fork'].includes(data.source)) event.source = data.source;
    return event;
  }
  if (kind === 'SessionEnd') return event;

  const turn = identifier(session, data.turn_id);
  if (turn) {
    event.turn = turn;
    const uuid = uuidV7Pattern.exec(data.turn_id);
    // Public turn IDs are UUIDv7. Keep only the sortable time prefix and
    // sub-millisecond ordering bits, independently of the hashed full ID.
    if (uuid) event.turnOrder = uuid[1] + uuid[2] + uuid[3];
  }
  if (data.agent_id !== undefined && data.agent_id !== null) {
    const actor = identifier(session, data.agent_id);
    if (!actor || data.agent_id === data.session_id) return;
    event.actor = actor;
  }
  switch (kind) {
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PermissionRequest': {
      if (!turn || data.review_only === true) return;
      const [station, label, waits] = toolDetails(data.tool_name);
      event.station = station;
      event.label = label;
      if (waits) event.waits = true;
      if (kind === 'PermissionRequest') return event;
      event.call = identifier(session, data.tool_use_id);
      if (!event.call) return;
      if (kind === 'PostToolUse') {
        if (label === 'MCP tool' && typeof data.tool_response?.isError === 'boolean') {
          event.outcome = data.tool_response.isError ? 'failed' : 'completed';
        }
        if (data.tool_name === 'spawn_agent') {
          const child = readLegacySpawnId(data.tool_response);
          if (child && child !== data.session_id && child !== data.agent_id) event.child = identifier(session, child);
        }
      }
      return event;
    }
    case 'PreModelRequest':
    case 'PostModelRequest': {
      if (!turn) return;
      // Use the host's issuing thread as a second trustworthy actor field on this event only.
      const thread = identifier(session, data.thread_id);
      if (thread && data.thread_id !== data.session_id) {
        if (event.actor && event.actor !== thread) return;
        event.actor = thread;
      }
      const call = identifier(session, data.request_id);
      if (call && Number.isSafeInteger(data.attempt_number) && data.attempt_number > 0) {
        event.call = `${call}:${data.attempt_number}`;
      }
      event.compactionModel = data.kind === 'foreground_compaction' || data.kind === 'background_compaction';
      if (kind === 'PostModelRequest') {
        if (['completed', 'failed', 'cancelled'].includes(data.status)) event.outcome = data.status;
        const tokenUsage = readTokenUsage(data.token_usage);
        if (tokenUsage) event.tokenUsage = tokenUsage;
      }
      return event;
    }
    case 'SubagentStart':
    case 'SubagentStop':
      if (!event.actor || !turn) return;
      return event;
    case 'PreCompact':
    case 'PostCompact':
      if (!turn) return;
      if (data.trigger === 'auto' || data.trigger === 'manual') event.trigger = data.trigger;
      return event;
    case 'Stop':
    case 'Interrupt':
      if (event.actor) return;
      return turn ? event : undefined;
    case 'UserPromptSubmit':
      return turn ? event : undefined;
  }
}
