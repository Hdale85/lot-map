import { createHash, randomBytes } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const maximumTickets = 128;
const lifetimeMs = 45_000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const token = /^[A-Za-z0-9_-]{43}$/;
const hashThread = (id) => createHash('sha256').update(`lot-map launch ${id}`).digest('hex');

function requirePrivate(stat, directory) {
  if (!stat || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 ||
      (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) {
    throw new Error('Lot Map launch storage must be private and owned by the current user.');
  }
}

function openTickets(create) {
  const root = process.env.CODEX_HOME || join(homedir(), '.codex');
  if (!isAbsolute(root)) throw new Error('Lot Map launch storage needs an absolute Codex directory.');
  const directory = join(root, 'lot-map', 'launch');
  if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
  requirePrivate(lstatSync(directory, { throwIfNoEntry: false }), true);
  const path = join(directory, 'tickets.sqlite');
  if (create) {
    try {
      closeSync(openSync(path, 'wx', 0o600));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  requirePrivate(lstatSync(path, { throwIfNoEntry: false }), false);
  const journal = lstatSync(`${path}-journal`, { throwIfNoEntry: false });
  if (journal) requirePrivate(journal, false);
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 500; PRAGMA secure_delete = ON;');
    if (create) db.exec(`CREATE TABLE IF NOT EXISTS tickets (
      handle TEXT PRIMARY KEY,
      thread_hash TEXT NOT NULL,
      expires INTEGER NOT NULL,
      url TEXT NOT NULL
    ) STRICT`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function validBrowserUrl(value) {
  if (typeof value !== 'string' || value.length > 100) return false;
  const url = URL.parse(value);
  return url?.href === value && url.protocol === 'http:' && url.hostname === '127.0.0.1' && Boolean(url.port) &&
    url.pathname === '/' && !url.username && !url.password && !url.search && token.test(url.hash.slice(1));
}

export function issueLaunchTicket(threadId, url) {
  if (typeof threadId !== 'string' || !uuid.test(threadId) || !validBrowserUrl(url)) {
    throw new Error('Lot Map requires a trusted local chat and loopback view.');
  }
  const db = openTickets(true);
  const now = Date.now();
  const handle = randomBytes(32).toString('base64url');
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('DELETE FROM tickets WHERE expires <= ?').run(now);
    if (db.prepare('SELECT count(*) AS total FROM tickets').get().total >= maximumTickets) {
      db.exec('COMMIT');
      throw new Error('Too many pending Lot Map launches.');
    }
    db.prepare('INSERT INTO tickets VALUES (?, ?, ?, ?)').run(handle, hashThread(threadId), now + lifetimeMs, url);
    db.exec('COMMIT');
    return handle;
  } finally {
    db.close();
  }
}

function redeemLaunchTicket(threadId, handle) {
  if (typeof threadId !== 'string' || !uuid.test(threadId) || !token.test(handle ?? '')) return;
  const db = openTickets(false);
  try {
    const now = Date.now();
    db.prepare('DELETE FROM tickets WHERE expires <= ?').run(now);
    return db.prepare(`DELETE FROM tickets
      WHERE handle = ? AND thread_hash = ? AND expires > ? RETURNING url`).get(handle, hashThread(threadId), now)?.url;
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const url = redeemLaunchTicket(process.env.CODEX_THREAD_ID, process.argv[2]);
    if (validBrowserUrl(url)) process.stdout.write(`${url}\n`);
    else process.exitCode = 1;
  } catch {
    process.exitCode = 1;
  }
}
