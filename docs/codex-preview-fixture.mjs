// Synthetic lifecycle observations used for the public Codex screenshot.
import { normalizeHook } from '../codex/collector/events.mjs'
import { projectBoard } from '../codex/collector/board.mjs'

export function previewBoard(now) {
  const rows = []
  const emit = (age, hook_event_name, fields = {}) => {
    const event = normalizeHook({ session_id: 'synthetic-preview', turn_id: 'preview-turn', hook_event_name, ...fields }, now - age)
    if (!event) throw new Error('Invalid preview event: ' + hook_event_name)
    rows.push({ ...event, id: rows.length + 1 })
  }
  const agent = { agent_id: 'first-demo-agent' }
  const model = { model: 'gpt-6', request_id: 'demo-request', attempt_number: 1 }
  const shell = { tool_name: 'Bash', tool_use_id: 'demo-shell' }
  const mcp = { tool_name: 'mcp__demo__check', tool_use_id: 'demo-check' }
  emit(52000, 'SessionStart', { source: 'startup', model: 'gpt-6' })
  emit(51000, 'UserPromptSubmit')
  emit(49000, 'PreModelRequest', model)
  emit(42000, 'PostModelRequest', { ...model, status: 'completed', token_usage: { total_tokens: 28512, input_tokens: 25000, output_tokens: 3512 } })
  emit(35000, 'PreToolUse', shell)
  emit(31500, 'PostToolUse', shell)
  emit(23500, 'SubagentStart', agent)
  emit(8000, 'PreToolUse', mcp)
  emit(6200, 'PostToolUse', { ...mcp, tool_response: { isError: true } })
  emit(1400, 'PreToolUse', { tool_name: 'apply_patch', tool_use_id: 'demo-patch', ...agent })
  emit(250, 'PreModelRequest', { ...model, request_id: 'demo-second' })
  return projectBoard(rows, { now, startedAt: now - 52000 })
}
