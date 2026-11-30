import { execFile, execFileSync } from 'node:child_process';

function warnFailure(action, error, stderr = '') {
  const detail = stderr.trim().slice(-2000);
  console.error(
    `warning: cli-relay ${action} failed (${error.code ?? 'unknown'}): ${error.message}` +
    (detail ? `\n${detail}` : ''),
  );
}

function signalGroup(pgid, signal) {
  // POSIX -1 targets every permitted process, never a single process group.
  if (!Number.isSafeInteger(pgid) || pgid <= 1) return false;
  try {
    process.kill(-pgid, signal);
    return true;
  } catch (error) {
    // An already-exited POSIX group is expected during cleanup. Permissions and
    // other real failures must not disappear behind the same empty catch.
    if (error.code !== 'ESRCH') warnFailure(`process group ${pgid} signal ${signal}`, error);
    return false;
  }
}

export function isProcessGroupAlive(pgid) {
  if (!pgid || process.platform === 'win32') return false;
  return signalGroup(pgid, 0);
}

// Capture before signalling: once a parent exits, ps can no longer associate its
// reparented children with this tree. Keep captured groups through escalation.
function captureGroups(pid, groups) {
  try {
    const rows = execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,pgid='], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 2000, maxBuffer: 4 * 1024 * 1024,
    }).trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number))
      .filter(([id, parent, group, extra]) => extra === undefined &&
        Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(parent) && parent >= 0 &&
        Number.isSafeInteger(group) && group > 0);
    const ownGroup = rows.find(([id]) => id === process.pid)?.[2];
    const descendants = new Set([pid]);
    // A previously captured group can still have children after the root exits.
    for (const [id, , group] of rows) if (group === pid || groups.has(group)) descendants.add(id);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [id, parent, group] of rows) {
        if (!descendants.has(parent) || descendants.has(id)) continue;
        descendants.add(id);
        if (group > 1 && group !== ownGroup) groups.add(group);
        changed = true;
      }
    }
  } catch {
    // Keep the existing group cleanup and diagnostics when ps is unavailable;
    // optional discovery must not add stderr to the default signal paths.
  }
}

export function isProcessTreeAlive(pid, groups) {
  if (process.platform === 'win32') return false;
  return [...new Set([pid, ...groups])].some(isProcessGroupAlive);
}

// POSIX stays synchronous and signals every reachable descendant process group.
// Windows has no equivalent group signalling: one forceful, shell-free taskkill
// targets the positive root PID. Callers must await it before forcing their exit.
export function killProcessTree(pid, signal, groups = new Set()) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  if (process.platform !== 'win32') {
    captureGroups(pid, groups);
    // Signal children first, with the root last. Never signal our own group.
    for (const group of [...groups].reverse()) if (group !== pid) signalGroup(group, signal);
    signalGroup(pid, signal);
    return;
  }
  return new Promise((resolve) => {
    try {
      execFile('taskkill', ['/T', '/F', '/PID', String(pid)], {
        windowsHide: true,
        shell: false,
      }, (error, _stdout, stderr) => {
        if (error) warnFailure(`taskkill /PID ${pid}`, error, stderr);
        resolve();
      });
    } catch (error) {
      warnFailure(`taskkill /PID ${pid}`, error);
      resolve();
    }
  });
}
