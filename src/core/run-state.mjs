import { execFileSync } from 'node:child_process';

export function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

// A persisted PID alone is never evidence of ownership: the OS can reuse it.
export function safeRunPid(pid, started, wrapper = false) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 }).trim();
    if (!command) return false;
    if (wrapper) return /(?:^|\s)(?:\S*[/\\])?cli-relay(?:\.mjs)?(?:\s|$)/.test(command);
    const start = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000, env: { ...process.env, LC_ALL: 'C' } }).trim();
    const delta = Date.parse(start) - Date.parse(started);
    return Number.isFinite(delta) && Math.abs(delta) < 2000;
  } catch { return false; }
}
