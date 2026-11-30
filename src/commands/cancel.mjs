import { withLock } from '../core/lock.mjs';
import { loadMap, saveMap } from '../core/map-store.mjs';
import { killProcessTree, isProcessGroupAlive, isProcessTreeAlive } from '../core/process-tree.mjs';
import { pidAlive, safeRunPid } from '../core/run-state.mjs';
import { RelayError } from '../core/errors.mjs';
import { SPAWN_KILL_GRACE_MS } from '../config.mjs';

function markReady(session) {
  session.status = 'ready';
  session.last_cancelled_by_wrapper = false;
  session.last_signal = 'SIGTERM';
  delete session.run;
}

function sameRun(session, snapshot) {
  return session?.status === 'running' && session.backend === snapshot.backend &&
    session.run_started_iso === snapshot.run_started_iso &&
    ['pid', 'wrapper_pid', 'started_iso', 'wrapper_started_iso'].every((key) => session.run?.[key] === snapshot.run?.[key]);
}

export async function cmdCancel(args) {
  const force = args.includes('--force');
  const names = args.filter((arg) => arg !== '--force');
  if (names.length !== 1 || names[0].startsWith('--')) {
    throw new RelayError('CANCEL_USAGE', 'usage: cli-relay cancel <thread> [--force]', { exitCode: 2 });
  }
  const thread = names[0];
  let waiting = false;
  let snapshot = null;
  // Synchronous map callbacks only. The grace and polling waits hold no lock.
  await withLock(() => {
    const map = loadMap();
    const session = map.sessions[thread];
    if (!session || session.status !== 'running') {
      console.log(`thread "${thread}" is not running`);
      return;
    }
    const run = session.run;
    if (!run) {
      if (!force) throw new RelayError('CANCEL_UNKNOWN_PID', `thread "${thread}" has no recorded run; cannot safely cancel`);
      markReady(session);
      saveMap(map);
      console.log(`cleared thread "${thread}"; no recorded process to signal`);
      return;
    }
    if (!Number.isSafeInteger(run.pid) || run.pid <= 1 ||
        !Number.isSafeInteger(run.wrapper_pid) || run.wrapper_pid <= 0 || run.pid === run.wrapper_pid) {
      throw new RelayError('CANCEL_INVALID_PID', `thread "${thread}" has invalid run pids; cannot safely cancel`);
    }
    snapshot = { ...session, run: { ...run } };
    const verifiedWrapper = pidAlive(run.wrapper_pid) &&
      safeRunPid(run.wrapper_pid, run.wrapper_started_iso, true, thread);
    if (verifiedWrapper) {
      try {
        process.kill(run.wrapper_pid, 'SIGTERM');
        waiting = true;
        return;
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
        // It exited between inspection and signalling. Recover its backend.
      }
    }
    // An unrelated/reused wrapper PID must never be signalled, even with force.
    const backendAlive = pidAlive(run.pid) || isProcessGroupAlive(run.pid);
    if (backendAlive && !force && !safeRunPid(run.pid, run.started_iso)) {
      throw new RelayError('CANCEL_UNSAFE_PID', `cannot verify pid ${run.pid} for thread "${thread}"; refusing to signal (use --force)`);
    }
  });
  if (!snapshot) return;
  const run = snapshot.run;
  if (!waiting) {
    const groups = new Set();
    await killProcessTree(run.pid, 'SIGTERM', groups);
    if (process.platform !== 'win32' && isProcessTreeAlive(run.pid, groups)) {
      await new Promise((resolve) => setTimeout(resolve, SPAWN_KILL_GRACE_MS));
      await killProcessTree(run.pid, 'SIGKILL', groups);
    }
    await withLock(() => {
      const map = loadMap();
      const session = map.sessions[thread];
      if (!sameRun(session, snapshot)) return;
      markReady(session);
      saveMap(map);
    });
    return;
  }
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const session = loadMap().sessions[thread];
    if (!sameRun(session, snapshot)) {
      console.log(session?.status === 'running' ? `run for thread "${thread}" was replaced` :
        session?.last_cancelled_by_wrapper ? `cancelled thread "${thread}"` : `thread "${thread}" finished before cancel took effect`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new RelayError('CANCEL_TIMEOUT', `thread "${thread}" is still running after 10 s`);
}
