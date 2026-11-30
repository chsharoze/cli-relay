import { RelayError } from './errors.mjs';

export function validOwner(id) {
  return typeof id === 'string' && id.length > 0 && [...id].length <= 200 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(id);
}

export function resolveDriver(flag, env = process.env) {
  if (flag !== undefined) {
    if (!validOwner(flag)) {
      throw new RelayError('INVALID_OWNER', '--owner requires a non-empty id of at most 200 characters without control characters', { exitCode: 2 });
    }
    return { kind: 'flag', id: flag };
  }
  for (const [name, kind] of [['CLI_RELAY_OWNER', 'env'], ['CLAUDE_CODE_SESSION_ID', 'claude-code']]) {
    if (validOwner(env[name])) return { kind, id: env[name] };
  }
  return null;
}

export function recordDriver(session, mode, driver, cwd, iso) {
  if (mode === 'fresh') {
    if (driver) session.owner = { ...driver, cwd, set_iso: iso };
    else delete session.owner;
  }
  if (driver) session.last_driver = { ...driver, cwd, at_iso: iso };
  else delete session.last_driver;
}
