import { loadArchive, saveArchive, addArchived, eligibleThreads } from '../core/archive-store.mjs';
import { loadMap, saveMap } from '../core/map-store.mjs';
import { withLock } from '../core/lock.mjs';
import { RelayError } from '../core/errors.mjs';

function archiveOptions(args) {
  let days = 30;
  let apply = false;
  let seenDays = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--apply') apply = true;
    else if (args[i] === '--older-than' && !seenDays) {
      const value = args[++i];
      days = Number(value);
      seenDays = true;
      if (!value || !/^\d+$/.test(value) || !Number.isFinite(days)) {
        throw new RelayError('ARCHIVE_USAGE', '--older-than requires non-negative whole days (digits only)', { exitCode: 2 });
      }
    } else throw new RelayError('ARCHIVE_USAGE', 'usage: cli-relay archive [--older-than <days>] [--apply]', { exitCode: 2 });
  }
  return { days, apply };
}

export async function cmdArchive(args) {
  const { days, apply } = archiveOptions(args);
  const select = () => eligibleThreads(loadMap().sessions, days);
  const eligible = apply ? await withLock(() => {
    const map = loadMap();
    const entries = eligibleThreads(map.sessions, days);
    if (!entries.length) return entries;
    const archive = loadArchive();
    const iso = new Date().toISOString();
    for (const { thread, session } of entries) addArchived(archive, thread, session, iso);
    // Write the destination first. A failure or crash can duplicate, never lose.
    saveArchive(archive);
    for (const { thread } of entries) delete map.sessions[thread];
    saveMap(map);
    return entries;
  }) : select();
  if (eligible.length) {
    console.log('thread\tbackend\tlast activity');
    for (const { thread, session, activity } of eligible) console.log(`${thread}\t${session.backend ?? '?'}\t${activity}`);
  }
  console.log(`${eligible.length} ${apply ? 'archived' : 'eligible'} thread(s)`);
}

export async function cmdUnarchive(args) {
  if (args.length !== 1 || args[0].startsWith('--')) {
    throw new RelayError('UNARCHIVE_USAGE', 'usage: cli-relay unarchive <thread>', { exitCode: 2 });
  }
  const thread = args[0];
  await withLock(() => {
    const map = loadMap();
    if (Object.hasOwn(map.sessions, thread)) throw new RelayError('UNARCHIVE_CONFLICT', `live thread "${thread}" already exists; refusing to overwrite`);
    const archive = loadArchive();
    if (!Object.hasOwn(archive.sessions, thread)) throw new RelayError('UNARCHIVE_MISSING', `no archived thread "${thread}"`);
    const session = { ...archive.sessions[thread] };
    delete session.archived_iso;
    Object.defineProperty(map.sessions, thread, { value: session, enumerable: true, configurable: true, writable: true });
    saveMap(map);
    delete archive.sessions[thread];
    saveArchive(archive);
  });
  console.log(`unarchived thread "${thread}"`);
}
