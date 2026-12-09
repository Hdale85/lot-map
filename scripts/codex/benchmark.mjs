import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectHook, MAX_EVENTS_PER_SESSION, readBoard } from '../../codex/collector/store.mjs';

const pluginRoot = fileURLToPath(new URL('../../codex/', import.meta.url));
const directory = mkdtempSync(join(tmpdir(), 'lot-map-benchmark-'));
const dataDir = join(directory, 'activity');
const sessionId = 'synthetic-benchmark-chat';
const hook = (index) => ({
  hook_event_name: 'PreToolUse',
  session_id: sessionId,
  turn_id: 'synthetic-turn',
  tool_use_id: `synthetic-tool-${index}`,
  tool_name: 'Bash',
});

function measure(samples, run) {
  const times = [];
  for (let index = 0; index < samples; index++) {
    const started = performance.now();
    run(index);
    times.push(performance.now() - started);
  }
  times.sort((a, b) => a - b);
  const percentile = (fraction) => Number(times[Math.ceil(samples * fraction) - 1].toFixed(2));
  return { samples, median: percentile(0.5), p95: percentile(0.95), maximum: percentile(1) };
}

try {
  for (let index = 0; index < MAX_EVENTS_PER_SESSION; index++) collectHook(hook(index), { dataDir });
  const before = readBoard(sessionId, { dataDir });
  const hookMs = measure(60, (index) => {
    const result = spawnSync('/bin/sh', [join(pluginRoot, 'collector', 'run-hook.sh')], {
      env: { ...process.env, PLUGIN_ROOT: pluginRoot, LOT_MAP_DATA_DIR: dataDir },
      input: JSON.stringify(hook(index + MAX_EVENTS_PER_SESSION)),
    });
    if (result.status !== 0) throw new Error('The packaged hook command did not complete.');
  });
  const after = readBoard(sessionId, { dataDir });
  if (after.codex.observedAt <= before.codex.observedAt) throw new Error('The packaged hook command did not record events.');
  const readMs = measure(200, () => readBoard(sessionId, { dataDir }));
  console.log(JSON.stringify({ hookMs, readMs }, null, 2));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
