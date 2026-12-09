import { collectHook } from './store.mjs';

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const observedAt = Date.now();

try {
  const parts = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_INPUT_BYTES) break;
    parts.push(chunk);
  }
  if (size <= MAX_INPUT_BYTES) {
    const payload = JSON.parse(Buffer.concat(parts, size).toString('utf8'));
    collectHook(payload, { now: observedAt });
  }
} catch {
  // Telemetry is best effort. Leave hook stdout/stderr empty so the Codex
  // operation can always continue and no raw data appears in diagnostics.
}
