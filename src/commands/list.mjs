import { MAP_PATH } from '../config.mjs';
import { loadMap } from '../core/map-store.mjs';
import { listLoopThreads } from '../governance/approval.mjs';
import { resolveDriver, validOwner } from '../core/driver.mjs';
import { RelayError } from '../core/errors.mjs';
import { pidAlive } from '../core/run-state.mjs';
import { loadArchive } from '../core/archive-store.mjs';

export const THREAD_KEYS = Object.freeze(('thread backend status confirmed native_session_id turn_count created_iso ' +
  'last_run_iso run_started_iso last_exit_code last_signal last_timed_out consecutive_resume_failures ' +
  'last_model last_effort cwd owner last_driver run last_usage usage_total archived').split(' '));

function listOptions(args) {
  const options = {};
  const strict = args.some((arg) => ['--json', '--archived', '--owner', '--status'].includes(arg.split('=')[0]));
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json' || arg === '--archived') options[arg.slice(2)] = true;
    else if (['--owner', '--status'].includes(arg.split('=')[0])) {
      const name = arg.split('=')[0];
      const value = arg.includes('=') ? arg.slice(name.length + 1) : args[++i];
      if (value === undefined || value === '' || value.startsWith('--') ||
          (name === '--owner' && !validOwner(value))) {
        throw new RelayError('INVALID_LIST_FILTER', `${name} requires a valid value`, { exitCode: 2 });
      }
      options[name.slice(2)] = value;
    }
    else if (strict && arg.startsWith('--')) throw new RelayError('INVALID_LIST_FLAG', `unknown list flag: ${arg}`, { exitCode: 2 });
    // Historically list ignored extra arguments. Preserve that for unrelated tokens.
  }
  if (options.owner === 'me') options.owner = resolveDriver(undefined)?.id ?? null;
  return options;
}

export function threadObject(thread, session, archived = false) {
  const result = Object.fromEntries(THREAD_KEYS.map((key) => [key, session[key] ?? null]));
  const run = session.status === 'running' && session.run
    ? { ...session.run, alive: pidAlive(session.run.wrapper_pid) } : null;
  return { ...result, thread, cwd: session.binding?.cwd ?? null, run, archived };
}

function truncId(id, max = 24) {
  if (id == null) return '-';
  const value = String(id);
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function formatLoopThread(entry) {
  const reviewer = entry.model ? `${entry.reviewer ?? '?'} (${entry.model})` : (entry.reviewer ?? '?');
  return `  ${entry.thread}  ${entry.verdict ?? '-'}  ${reviewer}  ${entry.recorded_at ?? '-'}`;
}

export function cmdList(args = []) {
  const options = listOptions(args);
  const map = loadMap();
  const entries = [...Object.entries(map.sessions).map(([name, session]) => [name, session, false]),
    ...(options.archived ? Object.entries(loadArchive().sessions).map(([name, session]) => [name, session, true]) : [])]
    .filter(([, session]) =>
      (options.owner === undefined || (options.owner !== null &&
        (session.owner?.id === options.owner || session.last_driver?.id === options.owner))) &&
      (options.status === undefined || session.status === options.status));
  if (options.json) {
    console.log(JSON.stringify({ contract: 1, threads: entries.sort(([a], [b]) => a.localeCompare(b))
      .map(([name, session, archived]) => threadObject(name, session, archived)) }));
    return;
  }
  const names = entries.map(([name]) => name);
  // Best-effort: a corrupt approvals.json returns [] rather than breaking session listing.
  const loopOnly = options.owner !== undefined || options.status !== undefined ? [] :
    listLoopThreads().filter((entry) => !names.includes(entry.thread));
  if (names.length === 0 && loopOnly.length === 0) {
    console.log(`no threads recorded in ${MAP_PATH}`);
    return;
  }
  const columns = [
    'thread', 'backend', 'confirmed', 'native_session_id', 'status', 'turns', 'created_iso',
    'last_run_iso', 'last_exit_code', 'resume_fails', 'compacted', 'pins',
  ];
  const rows = entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, session, archived]) => {
    return {
      thread: name,
      backend: session.backend ?? '?',
      confirmed: session.confirmed ? 'yes' : 'no',
      native_session_id: truncId(session.native_session_id),
      status: session.status ?? '-',
      turns: session.turn_count ?? '-',
      created_iso: session.created_iso ?? '-',
      last_run_iso: session.last_run_iso ?? 'never',
      last_exit_code: session.last_exit_code ?? '-',
      resume_fails: session.consecutive_resume_failures ?? 0,
      compacted: session.compaction_detected === true
        ? 'YES'
        : session.compaction_detected === false ? 'no' : '-',
      pins: session.pinned_facts?.length ?? 0,
      ...(options.archived ? { archived: archived ? 'yes' : 'no' } : {}),
    };
  });
  if (options.archived) columns.push('archived');
  if (rows.length > 0) {
    const widths = Object.fromEntries(
      columns.map((column) => [
        column,
        Math.max(column.length, ...rows.map((row) => String(row[column]).length)),
      ]),
    );
    const formatRow = (values) => columns
      .map((column) => String(values[column]).padEnd(widths[column]))
      .join('  ');
    console.log(formatRow(Object.fromEntries(columns.map((column) => [column, column]))));
    console.log(columns.map((column) => '-'.repeat(widths[column])).join('  '));
    for (const row of rows) console.log(formatRow(row));
  }
  if (loopOnly.length > 0) {
    if (rows.length > 0) console.log('');
    console.log('loop-only threads (approval recorded, no session):');
    for (const entry of loopOnly) console.log(formatLoopThread(entry));
  }
}
