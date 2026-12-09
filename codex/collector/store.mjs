import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { projectBoard } from './board.mjs';
import { normalizeHook, sessionKey } from './events.mjs';

export const MAX_SESSIONS = 128;
export const MAX_EVENTS_PER_SESSION = 192;
export const RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const MAX_OPEN_PER_SESSION = 24;
const MAX_ROOT_ANCHORS = 4;
const FILE_NAME = 'activity-v1.sqlite';
const schemaVersion = (db) => db.prepare('PRAGMA user_version').get().user_version;
const starts = new Set(['PreModelRequest', 'PreToolUse']);
const finishes = new Set(['PostModelRequest', 'PostToolUse']);
const turnEnds = new Set(['Stop', 'SubagentStop', 'Interrupt']);
const rootAnchors = new Set(['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Stop', 'Interrupt']);

function pathState(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function checkPrivate(stat, directory) {
  const typeMatches = directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1;
  if (!typeMatches || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new Error('Lot Map storage must be private and owned by the current user.');
  }
}

function getFilePath(dataDir, create) {
  // Legacy Codex plugins provide PLUGIN_DATA to hooks but not their MCP server.
  const defaultPath = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'lot-map', 'activity');
  const directory = dataDir || process.env.LOT_MAP_DATA_DIR || defaultPath;
  if (!isAbsolute(directory) || !process.getuid) throw new Error('Lot Map requires a private absolute storage path on macOS or Linux.');
  if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const directoryStat = pathState(directory);
  if (!directoryStat) return;
  checkPrivate(directoryStat, true);

  const path = join(directory, FILE_NAME);
  if (create && !pathState(path)) {
    try {
      closeSync(openSync(path, 'wx', 0o600));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const databaseStat = pathState(path);
  if (!databaseStat) return;
  checkPrivate(databaseStat, false);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const stat = pathState(path + suffix);
    if (stat) checkPrivate(stat, false);
  }
  return path;
}

function prepareWriter(db) {
  // Node 22.13 does not yet support the constructor's timeout option.
  db.exec('PRAGMA busy_timeout = 200; PRAGMA foreign_keys = ON');
  const version = schemaVersion(db);
  if (version !== 0 && version !== 1) throw new Error('Unsupported Lot Map storage version.');
  if (version === 0) {
    db.exec(`
      PRAGMA journal_mode = WAL;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS sessions (
        session TEXT PRIMARY KEY,
        started INTEGER,
        seen INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY,
        session TEXT NOT NULL REFERENCES sessions(session) ON DELETE CASCADE,
        observed INTEGER NOT NULL,
        phase INTEGER NOT NULL,
        scope TEXT,
        operation TEXT,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS events_session_observed ON events(session, observed DESC, id DESC);
      CREATE INDEX IF NOT EXISTS events_observed ON events(observed);
      PRAGMA user_version = 1;
      COMMIT;
    `);
  }
  db.exec('PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON');
}

function insertEvent(db, { session, observedAt, ...fields }) {
  const { kind, turn, actor, call } = fields;
  const scope = turn ? `${actor ?? 'root'}:${turn}` : null;
  const operation = call ? `${scope}:${kind.endsWith('ModelRequest') ? 'model' : 'tool'}:${call}` : null;
  let phase = 0;
  if (operation && starts.has(kind)) {
    const alreadyEnded = db.prepare(`
      SELECT 1 FROM events
      WHERE session = ? AND ((phase = 2 AND operation = ?) OR (phase IN (3, 4) AND scope = ?))
      LIMIT 1
    `).get(session, operation, scope);
    phase = alreadyEnded ? 0 : 1;
  } else if (operation && finishes.has(kind)) {
    phase = 2;
    const beginning = db.prepare(`
      SELECT id, observed FROM events
      WHERE session = ? AND operation = ? AND phase = 1 AND observed <= ?
      ORDER BY observed, id LIMIT 1
    `).get(session, operation, observedAt);
    if (beginning) {
      fields.startedAt = beginning.observed;
      fields.startedId = beginning.id;
    }
    db.prepare('UPDATE events SET phase = 0 WHERE session = ? AND operation = ? AND phase = 1').run(session, operation);
  } else if (turnEnds.has(kind)) {
    phase = actor ? 4 : 3;
    db.prepare('UPDATE events SET phase = 0 WHERE session = ? AND scope = ? AND phase = 1').run(session, scope);
  } else if (rootAnchors.has(kind) && !actor && fields.source !== 'compact') {
    phase = 5;
    if (kind === 'SessionStart' || kind === 'SessionEnd') {
      db.prepare('UPDATE events SET phase = 0 WHERE session = ? AND phase = 1').run(session);
    }
  }
  db.prepare('INSERT INTO events(session, observed, phase, scope, operation, payload) VALUES (?, ?, ?, ?, ?, ?)')
    .run(session, observedAt, phase, scope, operation, JSON.stringify(fields));
}

/** Persist only a normalized event. The caller supplies local receipt time, never the hook body. */
export function collectHook(payload, { dataDir, now = Date.now() } = {}) {
  const event = normalizeHook(payload, now);
  if (!event) return false;
  const { session, observedAt, kind, source } = event;
  const file = getFilePath(dataDir, true);
  const db = new DatabaseSync(file);
  try {
    prepareWriter(db);
    db.exec('BEGIN IMMEDIATE');
    const started = kind === 'SessionStart' && source !== 'compact' ? observedAt : null;
    db.prepare(`
      INSERT INTO sessions(session, started, seen) VALUES (?, ?, ?)
      ON CONFLICT(session) DO UPDATE SET
        started = COALESCE(min(started, excluded.started), started, excluded.started),
        seen = max(seen, excluded.seen)
    `).run(session, started, observedAt);
    insertEvent(db, event);
    db.prepare(`
      DELETE FROM events WHERE id IN (
        SELECT id FROM events WHERE session = ?
        ORDER BY observed DESC, id DESC LIMIT -1 OFFSET ?
      )
      AND id NOT IN (
        SELECT max(id) FROM events WHERE session = ? AND phase = 1
        GROUP BY operation ORDER BY max(observed) DESC, max(id) DESC LIMIT ?
      )
      AND id NOT IN (
        SELECT id FROM events WHERE session = ? AND phase IN (3, 5)
        ORDER BY observed DESC, id DESC LIMIT ?
      )
    `).run(session, MAX_EVENTS_PER_SESSION, session, MAX_OPEN_PER_SESSION, session, MAX_ROOT_ANCHORS);
    db.prepare('DELETE FROM events WHERE observed < ?').run(now - RETENTION_MS);
    db.prepare('DELETE FROM sessions WHERE seen < ?').run(now - RETENTION_MS);
    db.prepare(`
      DELETE FROM sessions WHERE session IN (
        SELECT session FROM sessions ORDER BY seen DESC, rowid DESC LIMIT -1 OFFSET ?
      )
    `).run(MAX_SESSIONS);
    db.exec('COMMIT');
    return true;
  } finally {
    db.close();
  }
}

/** Get one chat's current immutable Board snapshot. Reading never creates the store. */
export function readBoard(sessionId, { dataDir, now = Date.now() } = {}) {
  const session = sessionKey(sessionId);
  if (!session) return projectBoard([]);
  const file = getFilePath(dataDir, false);
  if (!file) return projectBoard([]);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 100');
    if (schemaVersion(db) !== 1) return projectBoard([]);
    const rows = db.prepare(`
      SELECT e.id, e.observed, e.payload, s.started
      FROM events e JOIN sessions s ON s.session = e.session
      WHERE e.session = ? AND e.observed >= ?
      ORDER BY e.observed, e.id
    `).all(session, now - RETENTION_MS);
    return projectBoard(rows.map(({ id, observed, payload }) => ({
      ...JSON.parse(payload), id, observedAt: observed,
    })), { now, startedAt: rows[0]?.started ?? undefined });
  } finally {
    db.close();
  }
}
