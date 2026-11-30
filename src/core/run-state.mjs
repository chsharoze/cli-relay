import { execFileSync } from 'node:child_process';

export function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); }
  catch (error) { if (error.code !== 'EPERM') return false; }
  try {
    const stat = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 2000 }).trim();
    return stat !== '' && !stat.includes('Z');
  } catch { return true; } // Signal-0 succeeded, but process inspection is unavailable.
}

export function processStartedIso(pid) {
  try {
    const start = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 2000, env: { ...process.env, LC_ALL: 'C' },
    }).trim();
    return new Date(start).toISOString();
  } catch { return null; }
}

function wrapperThread(command, thread) {
  const tokens = command.split(/\s+/);
  if (!/(?:^|[/\\])node(?:js)?$/.test(tokens[0])) return false;
  let script = 1;
  while (['--no-warnings', '--enable-source-maps'].includes(tokens[script]) || /^--max-old-space-size=\d+$/.test(tokens[script] ?? '')) script++;
  if (tokens[script] === '--') script++;
  if (!/(?:^|[/\\])cli-relay(?:\.mjs)?$/.test(tokens[script] ?? '') || typeof thread !== 'string') return false;
  const valued = new Set(['--owner', '--tier', '--model', '--mode', '--effort', '--max-stdout-mb']);
  const switches = new Set(['--steps', '--confirm', '--dry-run', '--print-command']);
  const routing = [];
  for (let i = script + 1; i < tokens.length && routing.length < 3; i++) {
    const token = tokens[i];
    if (valued.has(token)) { i++; continue; }
    if (valued.has(token.split('=')[0]) && token.includes('=')) continue;
    if (switches.has(token)) continue;
    routing.push(token);
  }
  return routing[1] === thread && ['fresh', 'resume'].includes(routing[2]);
}

// A persisted PID alone is never evidence of ownership: the OS can reuse it.
export function safeRunPid(pid, started, wrapper = false, thread) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 2000 }).trim();
    if (!command) return false;
    if (wrapper && !wrapperThread(command, thread)) return false;
    const delta = Date.parse(processStartedIso(pid)) - Date.parse(started);
    return Number.isFinite(delta) && Math.abs(delta) < 2000;
  } catch { return false; }
}
