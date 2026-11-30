import { withLock } from '../core/lock.mjs';
import { loadMap, saveMap } from '../core/map-store.mjs';
import { killProcessTree, isProcessGroupAlive } from '../core/process-tree.mjs';
import { pidAlive, safeRunPid } from '../core/run-state.mjs';
import { RelayError } from '../core/errors.mjs';
import { SPAWN_KILL_GRACE_MS } from '../config.mjs';

export async function cmdCancel(args) {
  const force = args.includes('--force');
  const names = args.filter((arg) => arg !== '--force');
  if (names.length !== 1 || names[0].startsWith('--')) {
    throw new RelayError('CANCEL_USAGE', 'usage: cli-relay cancel <thread> [--force]', { exitCode: 2 });
  }
  const thread = names[0];
  let waiting = false;
  let run;
  await withLock(async () => {
    const map = loadMap();
    const session = map.sessions[thread];
    if (!session || session.status !== 'running') {
      console.log(`thread "${thread}" is not running`);
      return;
    }
    run = session.run;
    if (!run) throw new RelayError('CANCEL_UNKNOWN_PID', `thread "${thread}" has no recorded run; cannot safely cancel`);
    if (!Number.isSafeInteger(run.pid) || run.pid <= 0 ||
        !Number.isSafeInteger(run.wrapper_pid) || run.wrapper_pid <= 0) {
      throw new RelayError('CANCEL_INVALID_PID', `thread "${thread}" has invalid run pids; cannot safely cancel`);
    }
    const wrapperAlive = pidAlive(run.wrapper_pid);
    const pid = wrapperAlive ? run.wrapper_pid : run.pid;
    const backendAlive = pidAlive(run.pid) || isProcessGroupAlive(run.pid);
    if ((wrapperAlive || backendAlive) && !force && !safeRunPid(pid, run.started_iso, wrapperAlive)) {
      throw new RelayError('CANCEL_UNSAFE_PID', `cannot verify pid ${pid} for thread "${thread}"; refusing to signal (use --force)`);
    }
    if (wrapperAlive) {
      // Release the map lock so the wrapper can complete its own bookkeeping.
      process.kill(run.wrapper_pid, 'SIGTERM');
      waiting = true;
      return;
    }
    await killProcessTree(run.pid, 'SIGTERM');
    if (process.platform !== 'win32' && isProcessGroupAlive(run.pid)) {
      await new Promise((resolve) => setTimeout(resolve, SPAWN_KILL_GRACE_MS));
      await killProcessTree(run.pid, 'SIGKILL');
    }
    session.status = 'ready';
    session.last_cancelled_by_wrapper = false;
    session.last_signal = 'SIGTERM';
    delete session.run;
    saveMap(map);
  });
  if (!waiting) return;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const session = loadMap().sessions[thread];
    if (session?.status !== 'running' || session.run?.started_iso !== run.started_iso) {
      console.log(`cancelled thread "${thread}"`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new RelayError('CANCEL_TIMEOUT', `thread "${thread}" is still running after 10 s`);
}
