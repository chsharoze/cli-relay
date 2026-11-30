import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { STATE_DIR } from '../config.mjs';
import { isDeepStrictEqual } from 'node:util';

export const ARCHIVE_PATH = join(STATE_DIR, 'archive.json');

export function loadArchive() {
  if (!existsSync(ARCHIVE_PATH)) return { version: 1, sessions: {} };
  const archive = JSON.parse(readFileSync(ARCHIVE_PATH, 'utf8'));
  if (archive?.version !== 1 || !archive.sessions || typeof archive.sessions !== 'object' || Array.isArray(archive.sessions)) {
    throw new Error(`${ARCHIVE_PATH} must contain version 1 and a sessions object`);
  }
  return archive;
}

export function saveArchive(archive) {
  const tmp = `${ARCHIVE_PATH}.${process.pid}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, 'wx', 0o600);
    writeFileSync(fd, `${JSON.stringify(archive, null, 2)}\n`);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, ARCHIVE_PATH);
    // Make the rename durable before the caller removes live records.
    if (process.platform !== 'win32') {
      const dir = openSync(STATE_DIR, 'r');
      try { fsyncSync(dir); } finally { closeSync(dir); }
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmSync(tmp, { force: true });
  }
}

function date(value) {
  return typeof value === 'string' && value.trim() ? Date.parse(value) : NaN;
}

export function eligibleThreads(sessions, days = 30, now = Date.now()) {
  const limit = now - days * 86400000;
  return Object.entries(sessions).flatMap(([thread, session]) => {
    const created = date(session.created_iso);
    if (session.status === 'running' || !Number.isFinite(created) || created >= limit) return [];
    const newest = Math.max(...[created, date(session.last_run_iso), date(session.run_started_iso)].filter(Number.isFinite));
    return newest < limit ? [{ thread, session, activity: new Date(newest).toISOString() }] : [];
  }).sort((a, b) => a.thread.localeCompare(b.thread));
}

export function addArchived(archive, thread, session, iso) {
  if (Object.hasOwn(archive.sessions, thread)) {
    const older = archive.sessions[thread];
    const { archived_iso: _olderIso, ...olderRecord } = older;
    const { archived_iso: _newIso, ...newRecord } = session;
    if (isDeepStrictEqual(olderRecord, newRecord)) return;
    const base = `${thread}@${older.archived_iso ?? 'unknown'}`;
    let key = base;
    let suffix = 1;
    while (Object.hasOwn(archive.sessions, key)) key = `${base}@${suffix++}`;
    Object.defineProperty(archive.sessions, key, { value: older, enumerable: true, configurable: true, writable: true });
  }
  Object.defineProperty(archive.sessions, thread, {
    value: { ...session, archived_iso: iso }, enumerable: true, configurable: true, writable: true,
  });
}
