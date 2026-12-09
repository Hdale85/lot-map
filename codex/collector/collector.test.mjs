import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { collectHook, MAX_EVENTS_PER_SESSION, MAX_SESSIONS, readBoard, RETENTION_MS } from './store.mjs';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const storeURL = new URL('./store.mjs', import.meta.url).href;
const CHAT = 'chat-a';
const T0 = Date.UTC(2026, 2, 1);

function fixture(t) {
  const scratch = mkdtempSync(join(tmpdir(), 'lot-map-test-'));
  const dataDir = join(scratch, 'activity');
  t.after(() => rmSync(scratch, { force: true, recursive: true }));
  return { scratch, dataDir, dbPath: join(dataDir, 'activity-v1.sqlite') };
}

function hook(hook_event_name, fields = {}) {
  return {
    hook_event_name, session_id: CHAT, turn_id: 'turn-a',
    model: 'gpt-6.2-sol', ...fields,
  };
}

function clock(dataDir) {
  let now = T0;
  return {
    write(kind, fields) {
      assert.equal(collectHook(hook(kind, fields), { dataDir, now: now++ }), true);
    },
    read(chat = CHAT) { return readBoard(chat, { dataDir, now }); },
  };
}

test('projects tool, wait, model, token, compaction, stop and interrupt observations', (t) => {
  const { dataDir } = fixture(t);
  const { write, read } = clock(dataDir);
  assert.deepEqual(read(), { entries: [], counts: {}, codex: { state: 'unobserved' } });
  assert.equal(existsSync(dataDir), false);
  write('SessionStart', { source: 'startup' });
  assert.equal(read().codex.state, 'idle');
  assert.equal(read().codex.startedAt, T0);
  write('UserPromptSubmit');
  write('PreModelRequest', { request_id: 'req-a', attempt_number: 1 });
  assert.equal(read().codex.state, 'active');
  assert.equal(read().entries.at(-1).status, 'run');
  write('PostModelRequest', { request_id: 'req-a', attempt_number: 1, status: 'failed' });
  write('PreModelRequest', { request_id: 'req-a', attempt_number: 2 });
  const finish = { request_id: 'req-a', attempt_number: 2, status: 'completed', token_usage: {
    input_tokens: 120, cached_input_tokens: 75, output_tokens: 15, reasoning_output_tokens: 8, total_tokens: 135,
  } };
  write('PostModelRequest', finish);
  write('PostModelRequest', finish);
  write('PreToolUse', { tool_name: 'Bash', tool_use_id: 'shell-a' });
  write('PermissionRequest', { tool_name: 'Bash' });
  assert.equal(read().codex.state, 'waiting');
  write('PostToolUse', { tool_name: 'Bash', tool_use_id: 'shell-a' });
  assert.equal(read().codex.state, 'active');
  write('PreCompact', { trigger: 'auto' });
  write('PostCompact', { trigger: 'auto' });
  write('SessionStart', { source: 'compact' });
  assert.equal(read().codex.state, 'active');
  write('PreToolUse', { tool_name: 'mcp__synthetic__tool', tool_use_id: 'mcp-a' });
  write('PostToolUse', { tool_name: 'mcp__synthetic__tool', tool_use_id: 'mcp-a', tool_response: { isError: true } });
  write('Stop');
  const board = read();
  assert.equal(board.codex.state, 'idle');
  assert.equal(board.model, 'gpt-6.2-sol');
  assert.equal(board.context, undefined);
  assert.equal(board.entries.filter((entry) => entry.station === 'model').length, 2);
  assert.deepEqual(board.faults, { model: 1, web: 1 });
  assert.deepEqual(board.codex.tokenUsage, {
    inputTokens: 120, cachedInputTokens: 75, outputTokens: 15, reasoningOutputTokens: 8, totalTokens: 135,
  });
  const shell = board.entries.find((entry) => entry.station === 'shell');
  assert.equal(shell.endedAt - shell.startedAt, 2);

  write('UserPromptSubmit', { turn_id: 'turn-b' });
  write('PreToolUse', { turn_id: 'turn-b', tool_name: 'wait', tool_use_id: 'wait-b' });
  assert.equal(read().codex.state, 'waiting');
  write('Interrupt', { turn_id: 'turn-b' });
  write('Stop');
  assert.equal(read().codex.state, 'interrupted');
  assert.equal(read().entries.some((entry) => entry.status === 'run'), false);
});

test('handles delayed phases, restarts, unfinished work and aging', (t) => {
  const { dataDir } = fixture(t);
  const { write, read } = clock(dataDir);
  write('UserPromptSubmit');
  write('PostToolUse', { tool_name: 'Bash', tool_use_id: 'delayed' });
  write('PreToolUse', { tool_name: 'Bash', tool_use_id: 'delayed' });
  const shell = read().entries.at(-1);
  assert.equal(shell.status, 'ok');
  assert.equal(shell.endedAt, undefined);
  write('PreModelRequest', { request_id: 'old-request', attempt_number: 1 });
  assert.equal(read().entries.some((entry) => entry.status === 'run'), true);
  const stale = readBoard(CHAT, { dataDir, now: T0 + 3_700_000 });
  assert.equal(stale.codex.state, 'unobserved');
  assert.equal(stale.entries.some((entry) => entry.status === 'run'), false);
  write('SessionStart', { source: 'resume' });
  assert.equal(read().codex.state, 'idle');
  assert.equal(read().entries.some((entry) => entry.status === 'run'), false);
  write('UserPromptSubmit', { turn_id: 'new-turn' });
  write('SessionEnd');
  write('PostModelRequest', { turn_id: 'new-turn', request_id: 'old-request', attempt_number: 1, status: 'completed' });
  assert.equal(read().codex.state, 'ended');
  write('SessionStart', { source: 'resume' });
  assert.equal(read().codex.state, 'idle');
  // A new Node process sees the same snapshot.
  const otherProcess = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { readBoard } from ${JSON.stringify(storeURL)};
    console.log(readBoard('chat-a', { dataDir: process.argv[1], now: ${T0 + 50} }).codex.state);
  `, dataDir], { encoding: 'utf8' });
  assert.equal(otherProcess.status, 0, otherProcess.stderr);
  assert.equal(otherProcess.stdout.trim(), 'idle');
});

test('silent model and shell starts expire without inventing a finish, and late completions keep their duration', (t) => {
  const { dataDir } = fixture(t);
  const model = { request_id: 'quiet-request', attempt_number: 1 };
  const shell = { tool_name: 'Bash', tool_use_id: 'quiet-shell' };
  const write = (kind, fields, offset) => collectHook(hook(kind, fields), { dataDir, now: T0 + offset });
  const read = offset => readBoard(CHAT, { dataDir, now: T0 + offset });
  write('PreToolUse', shell, 0);
  write('PreModelRequest', model, 1000);
  assert.equal(read(119999).entries.filter(row => row.status === 'run').length, 2);
  write('PostToolUse', { tool_name: 'apply_patch', tool_use_id: 'other' }, 90000);
  assert.equal(read(150000).entries.filter(row => row.status === 'run').length, 2);
  const quiet = read(210000);
  assert.equal(quiet.codex.state, 'unobserved');
  assert.equal(quiet.codex.observedAt, T0 + 90000);
  assert.deepEqual(quiet.entries.map(row => row.station), ['files']);
  write('PostModelRequest', { ...model, status: 'completed' }, 2400000);
  const resumed = read(2400000);
  assert.equal(resumed.entries.some(row => row.status === 'run'), false);
  const finished = resumed.entries.find(row => row.station === 'model');
  assert.equal(finished.endedAt - finished.startedAt, 2399000);
  write('Stop', {}, 2400001);
  assert.equal(read(2600000).codex.state, 'idle');
});

test('newer ordered desktop turns take precedence over background arrivals for older turns', (t) => {
  const { dataDir } = fixture(t);
  const { write, read } = clock(dataDir);
  const earlier = '019cb173-d000-7000-8000-000000000001';
  const later = '019cb173-d002-7000-8000-000000000002';
  write('PreToolUse', { turn_id: later, tool_name: 'wait', tool_use_id: 'wait-later' });
  write('PreModelRequest', { turn_id: earlier, request_id: 'request-earlier', attempt_number: 1, model: 'gpt-5' });
  write('UserPromptSubmit', { turn_id: earlier });
  assert.equal(read().codex.state, 'waiting');
  assert.equal(read().model, 'gpt-6.2-sol');
  assert.equal(read().entries.some((entry) => entry.status === 'run' && entry.station === 'model'), false);
  write('Interrupt', { turn_id: earlier });
  assert.equal(read().codex.state, 'waiting');
  write('Interrupt', { turn_id: later });
  assert.equal(read().codex.state, 'interrupted');
});

test('groups independent nested and concurrent agents only from trusted session metadata', (t) => {
  const { dataDir } = fixture(t);
  const { write, read } = clock(dataDir);
  const parent = '00000000-0000-4000-8000-000000000001';
  const child = '00000000-0000-4000-8000-000000000002';
  const sibling = '00000000-0000-4000-8000-000000000003';
  write('SubagentStart', { agent_id: parent });
  const parentId = read().codex.agents[0].id;
  write('PostToolUse', {
    agent_id: parent, tool_use_id: 'spawn-v1', tool_name: 'spawn_agent',
    tool_response: JSON.stringify({ agent_id: child, nickname: 'private-nickname' }),
  });
  write('PostToolUse', {
    agent_id: parent, tool_use_id: 'spawn-v2', tool_name: 'collaborationspawn_agent',
    tool_response: JSON.stringify({ task_name: sibling }),
  });
  write('SubagentStart', { agent_id: child, turn_id: 'child-turn' });
  write('PreModelRequest', { session_id: CHAT, thread_id: sibling, turn_id: 'sibling-turn', request_id: 'req-sibling', attempt_number: 1 });
  write('SubagentStart', { session_id: 'chat-b', agent_id: child, turn_id: 'other-turn' });
  const items = read().codex.agents;
  assert.equal(items.length, 3);
  assert.equal(items[0].id, parentId);
  assert.equal(items[1].parentId, parentId);
  assert.equal(items[2].parentId, undefined);
  assert.notEqual(items[1].id, read('chat-b').codex.agents[0].id);
  assert.equal(read('chat-b').codex.agents.length, 1);
  write('SubagentStop', { agent_id: child, turn_id: 'child-turn' });
  const stopped = read().codex.agents.find((entry) => entry.id === items[1].id);
  assert.equal(stopped.state, 'ended');
  assert.equal(read().agents.length, 2);
});

test('rejects malformed events and never persists hook content or identifiers in clear text', (t) => {
  const { dataDir, dbPath } = fixture(t);
  const { write, read } = clock(dataDir);
  for (const payload of [
    null, [], hook('UnexpectedHook'), hook('Stop', { turn_id: null }),
    hook('PreToolUse', { tool_use_id: 'invalid id' }), hook('SessionEnd', { session_id: '../../other-chat' }),
    hook('SubagentStart', { agent_id: 'invalid id' }), hook('PreModelRequest', { agent_id: 'a', thread_id: 'b' }),
  ]) assert.equal(collectHook(payload, { dataDir, now: T0 }), false);
  assert.equal(existsSync(dataDir), false);
  const sentinel = 'SYNTHETIC-PRIVATE-HOOK-SENTINEL';
  write('UserPromptSubmit', {
    cwd: `/private/${sentinel}`, transcript_path: `/private/${sentinel}.jsonl`,
    prompt: sentinel, model: sentinel, session_id: sentinel, turn_id: sentinel,
  });
  write('PreToolUse', { tool_use_id: sentinel, tool_name: 'mcp__SYNTHETIC__PRIVATE', tool_input: { command: sentinel } });
  write('PostToolUse', { tool_use_id: sentinel, tool_name: 'mcp__SYNTHETIC__PRIVATE', tool_response: { text: sentinel } });
  write('Stop', { last_assistant_message: sentinel, error: sentinel });
  assert.equal(read(sentinel).codex.state, 'active');
  assert.equal(read(sentinel).model, undefined);
  assert.equal(JSON.stringify(read()).includes(sentinel), false);
  assert.equal(readFileSync(dbPath).includes(sentinel), false);
  assert.equal(readFileSync(dbPath).includes('mcp__SYNTHETIC__PRIVATE'), false);
  assert.equal(lstatSync(dataDir).mode & 0o777, 0o700);
  assert.equal(lstatSync(dbPath).mode & 0o777, 0o600);
});

test('rejects public and symlinked storage paths', (t) => {
  const { dataDir, dbPath, scratch } = fixture(t);
  const linked = join(scratch, 'linked');
  mkdirSync(dataDir, { mode: 0o700 });
  chmodSync(dataDir, 0o755);
  assert.throws(() => readBoard(CHAT, { dataDir }), /private/);
  chmodSync(dataDir, 0o700);
  symlinkSync(dataDir, linked, 'dir');
  assert.throws(() => collectHook(hook('SessionStart'), { dataDir: linked, now: T0 }), /private/);
  symlinkSync(join(scratch, 'other'), dbPath);
  assert.throws(() => collectHook(hook('SessionStart'), { dataDir, now: T0 }), /private/);
});

test('leaves an unsupported store version untouched', (t) => {
  const { dataDir, dbPath } = fixture(t);
  mkdirSync(dataDir, { mode: 0o700 });
  const existing = new DatabaseSync(dbPath);
  existing.exec('PRAGMA user_version = 999');
  existing.close();
  chmodSync(dbPath, 0o600);
  const before = readFileSync(dbPath);
  assert.equal(readBoard(CHAT, { dataDir }).codex.state, 'unobserved');
  assert.throws(() => collectHook(hook('SessionStart'), { dataDir, now: T0 }), /storage version/);
  assert.deepEqual(readFileSync(dbPath), before);
});

test('bounds stored chats and per-chat history, including removal of orphaned events', (t) => {
  const { dataDir, dbPath } = fixture(t);
  const { write } = clock(dataDir);
  for (let i = 0; i < MAX_SESSIONS + 5; i++) write('SessionStart', { session_id: `chat-${i}`, source: 'startup' });
  for (let i = 0; i < MAX_EVENTS_PER_SESSION + 25; i++) write('UserPromptSubmit', { turn_id: `turn-${i}` });
  const now = T0 + 1_000;
  const board = readBoard(CHAT, { dataDir, now });
  assert.equal(board.entries.length, 80);
  assert.equal(board.counts.you, MAX_EVENTS_PER_SESSION);
  assert.equal(readBoard('chat-0', { dataDir, now }).codex.state, 'unobserved');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS count FROM sessions').get().count, MAX_SESSIONS);
    assert.equal(db.prepare('SELECT count(*) AS count FROM events').get().count, MAX_SESSIONS - 1 + MAX_EVENTS_PER_SESSION);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    db.close();
  }
  assert.equal(readBoard(CHAT, { dataDir, now: now + RETENTION_MS }).codex.state, 'unobserved');
  assert.equal(collectHook(hook('SessionStart', { session_id: 'new-chat' }), { dataDir, now: now + RETENTION_MS }), true);
  const reopened = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(reopened.prepare('SELECT count(*) AS count FROM events').get().count, 1);
  } finally {
    reopened.close();
  }
});

test('retains a bounded number of long operations while unrelated observations roll over', (t) => {
  const { dataDir, dbPath } = fixture(t);
  const { write, read } = clock(dataDir);
  write('SessionStart', { source: 'startup' });
  write('PreToolUse', { tool_name: 'wait', tool_use_id: 'long-wait' });
  for (let i = 0; i < MAX_EVENTS_PER_SESSION + 25; i++) {
    write('PostToolUse', { agent_id: 'other-agent', tool_name: 'Bash', tool_use_id: `other-${i}` });
  }
  const running = read();
  assert.equal(running.codex.state, 'waiting');
  assert.equal(running.entries[0].label, 'Wait for agents');
  assert.equal(running.entries[0].status, 'run');
  write('PostToolUse', { tool_name: 'wait', tool_use_id: 'long-wait' });
  const closed = read().entries.at(-1);
  assert.equal(closed.id, running.entries[0].id);
  assert.equal(closed.label, 'Wait for agents returned');
  assert.ok(closed.endedAt - closed.startedAt > MAX_EVENTS_PER_SESSION);
  for (let i = 0; i < MAX_EVENTS_PER_SESSION + 28; i++) {
    write('PreToolUse', { tool_name: 'Bash', tool_use_id: `many-${i}` });
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS count FROM events').get().count, MAX_EVENTS_PER_SESSION + 1);
  } finally {
    db.close();
  }
});

test('concurrent independent processes capture dozens of chats, including shared writers', async (t) => {
  const { dataDir } = fixture(t);
  const batches = Array.from({ length: 8 }, (_, batch) => {
    const payloads = Array.from({ length: 6 }, (_, index) => hook('UserPromptSubmit', {
      session_id: `batch-${batch}-chat-${index}`,
    }));
    payloads.push(hook('PreToolUse', { tool_name: 'Bash', tool_use_id: `call-${batch}` }));
    return exec(process.execPath, ['--input-type=module', '-e', `
      import { collectHook } from ${JSON.stringify(storeURL)};
      for (const item of JSON.parse(process.argv[2])) {
        if (!collectHook(item, {dataDir: process.argv[1], now: ${T0}})) process.exit(2);
      }
    `, dataDir, JSON.stringify(payloads)]);
  });
  await Promise.all(batches);
  assert.equal(readBoard(CHAT, { dataDir, now: T0 }).entries.length, 8);
  for (let batch = 0; batch < 8; batch++) {
    for (let index = 0; index < 6; index++) {
      assert.equal(readBoard(`batch-${batch}-chat-${index}`, { dataDir, now: T0 }).entries.length, 1);
    }
  }
});

test('packaged shell entrypoint is silent and ignores malformed and oversized input', (t) => {
  const { dataDir, scratch } = fixture(t);
  const manifest = JSON.parse(readFileSync(new URL('./hooks.json', import.meta.url), 'utf8'));
  const command = manifest.hooks.UserPromptSubmit[0].hooks[0].command;
  for (const input of ['not JSON', 'x'.repeat(2 * 1024 * 1024 + 10), JSON.stringify(hook('UserPromptSubmit'))]) {
    const result = spawnSync('/bin/sh', ['-c', command], {
      cwd: scratch, input, encoding: 'utf8',
      env: { ...process.env, PLUGIN_ROOT: root, LOT_MAP_DATA_DIR: dataDir },
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  }
  assert.equal(readBoard(CHAT, { dataDir }).codex.state, 'active');
});

test('MCP config launches through the same packaged Node resolver as hooks', () => {
  const manifest = JSON.parse(readFileSync(new URL('../mcp.json', import.meta.url), 'utf8'));
  const { command, args, cwd } = manifest.mcpServers.lot_map;
  const server = args.at(-1);
  const result = spawnSync(command, [...args.slice(0, -1), '--check', server], {
    cwd: join(root, cwd), encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});
