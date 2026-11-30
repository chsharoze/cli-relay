import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function harness(label) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `relay-${label}-`)));
  const home = join(scratch, 'home');
  const state = join(home, '.cli-relay');
  const bin = join(scratch, 'bin');
  mkdirSync(state, { recursive: true });
  mkdirSync(bin);
  const route = fileURLToPath(new URL('../../cli-relay.mjs', import.meta.url));
  const mapPath = join(state, 'sessions.json');
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin` };
  const executable = (name, body) => {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${body}`);
    chmodSync(join(bin, name), 0o755);
  };
  executable('agy', `console.log(JSON.stringify({conversation_id:'stub-id',response:'ok'}));`);
  // All other backends are inert, even on a host with authenticated CLIs.
  for (const name of ['codex', 'claude', 'command-code']) executable(name, 'process.exitCode = 1;');
  let passed = 0;
  return {
    scratch, home, state, bin, route, env, mapPath, executable,
    config: (value) => writeFileSync(join(state, 'config.json'), JSON.stringify(value)),
    seed: (sessions) => writeFileSync(mapPath, JSON.stringify({ version: 1, sessions })),
    sessions: () => JSON.parse(readFileSync(mapPath, 'utf8')).sessions,
    run(args, extra = {}) {
      const result = spawnSync(process.execPath, [route, ...args], {
        cwd: scratch, encoding: 'utf8', env: { ...env, ...extra }, timeout: 20000,
      });
      if (result.error) throw result.error;
      return { code: result.status, out: result.stdout, err: result.stderr };
    },
    start(args, extra = {}) {
      const child = spawn(process.execPath, [route, ...args], { cwd: scratch, env: { ...env, ...extra } });
      const result = { child, out: '', err: '' };
      child.stdout.on('data', (b) => { result.out += b; });
      child.stderr.on('data', (b) => { result.err += b; });
      result.done = new Promise((resolve) => child.on('close', (code) => { result.code = code; resolve(result); }));
      return result;
    },
    async test(name, fn) { await fn(); passed++; console.log(`PASS: ${name}`); },
    finish() { console.log(`${passed} passed`); rmSync(scratch, { recursive: true, force: true }); },
  };
}
export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until(fn) {
  const deadline = Date.now() + 6000;
  while (!fn()) { assert.ok(Date.now() < deadline, 'condition timed out'); await delay(20); }
}
export function ok(result, code = 0) { assert.equal(result.code, code, result.err); return result; }
