import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { modelFamily, newestSibling } from '../src/core/model-family.mjs';
import { harness, ok, until } from './fixtures/interop-harness.mjs';

const h = harness('default-check');
const agy = 'gemini-4-neon-low';
const codex = 'gpt-6.1-sol';
const commandCode = 'z-ai/glm-5.3';
const sizeVariants = [
  ['agy', 'gpt-oss-20b-medium', 'gpt-oss-120b-medium'],
  ['command-code', 'nvidia/nemotron-70b', 'nvidia/nemotron-340b'],
];
const callsPath = join(h.bin, 'calls.log');
const cacheDir = join(h.home, '.codex');
const cachePath = join(cacheDir, 'models_cache.json');

// Captured from 1.3.0 with all four binaries stubbed and both defaults current.
const golden = [
  'codex: available (found; tried: codex; resolved: codex)',
  'agy: available (found; tried: agy; resolved: agy)',
  'claude-code: available (found; tried: claude; resolved: claude)',
  'command-code: available (found; tried: command-code; resolved: command-code)',
  '',
].join('\n');

function config(backends = { agy: { model: agy }, 'command-code': { model: commandCode } }) {
  h.config({ backends });
}

function stubCatalog(name, output, action = '') {
  const command = name === 'agy' ? 'models' : '--list-models';
  h.executable(name, `
const fs = require('node:fs');
const calls = ${JSON.stringify(callsPath)};
fs.appendFileSync(calls, ${JSON.stringify(name + ' ')} + process.argv.slice(2).join(' ') + '\\n');
if (process.argv[2] === ${JSON.stringify(command)}) {
  const emit = () => process.stdout.write(${JSON.stringify(output)});
  ${action || 'emit();'}
}
`);
}

function doctor(out = golden, { args = [], env, code = 0 } = {}) {
  writeFileSync(callsPath, '');
  assert.deepEqual(h.run(['doctor', ...args], env), { code, out, err: '' });
  return readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean).sort();
}

try {
  h.env.PATH = h.bin;
  h.executable(process.platform === 'win32' ? 'where' : 'which', `
const { accessSync, constants } = require('node:fs');
const { join } = require('node:path');
try { accessSync(join(__dirname, process.argv[2]), constants.X_OK); }
catch { process.exitCode = 1; }
`);

  await h.test('model families preserve the exact text surrounding the first version', () => {
    for (const [id, candidate] of [
      ['gpt-6.1-sol', 'gpt-6.2-sol'],
      ['gpt-6-sol', 'gpt-6.1-sol'],
      ['deepseek/deepseek-v4-flash', 'deepseek/deepseek-v4.1-flash'],
      ['z-ai/glm-5.3', 'z-ai/glm-5.4'],
      ['model3', 'model4'],
      ['provider/3-model', 'provider/4-model'],
    ]) assert.equal(newestSibling(id, [candidate]), candidate);

    for (const [id, candidate] of [
      ['gpt-6.2-sol', 'gpt-6.3-astra'],
      ['gpt-6.2-sol', 'gpt-6.2-astra'],
      ['deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4.2-flash-fast'],
      ['deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4.1-flash-fast'],
      ['gemini-4-neon-low', 'gemini-5-neon-high'],
      ['gemini-4-neon-low', 'gemini-4-neon-high'],
      ['moonshotai/kimi-k3', 'moonshotai/kimi-k3.1-pro'],
    ]) assert.notEqual(modelFamily(id).family, modelFamily(candidate).family);
  });

  await h.test('versions compare numerically with zero padding and the newest sibling wins', () => {
    assert.equal(newestSibling('gpt-6.9-sol', ['gpt-6.11-sol', 'gpt-6.10-sol']), 'gpt-6.11-sol');
    assert.equal(newestSibling('gpt-6.9-sol', ['gpt-6.10-sol']), 'gpt-6.10-sol');
    assert.equal(newestSibling('gpt-6-sol', ['gpt-6.0-sol', 'gpt-6.0.0-sol', 'gpt-5.99-sol']), null);
    assert.equal(newestSibling('model-6.9007199254740992', ['model-6.9007199254740993']),
      'model-6.9007199254740993');
  });

  await h.test('size-style tokens have no version and leave other version tokens intact', () => {
    for (const [, id, larger] of sizeVariants) {
      assert.equal(modelFamily(id), null, id);
      assert.equal(modelFamily(larger), null, larger);
      assert.equal(newestSibling(id, [id, larger]), null, id);
    }
    for (const id of ['4o', 'gpt-4o', 'provider/4o', 'model-4.1b']) {
      assert.equal(modelFamily(id), null, id);
    }
    for (const [id, family, version] of [
      ['llama-3.1-8b', 'llama-{version}-8b', [3n, 1n]],
      ['qwen3.8-27b', 'qwen{version}-27b', [3n, 8n]],
      ['llama-4-scout-17b', 'llama-{version}-scout-17b', [4n]],
      ['llama-4-17b', 'llama-{version}-17b', [4n]],
      ['model-20B-v2', 'model-20B-v{version}', [2n]],
      ['provider/27b-model-4', 'provider/27b-model-{version}', [4n]],
      ['kimi-k3', 'kimi-k{version}', [3n]],
      ['minimax-m3', 'minimax-m{version}', [3n]],
      ['glm-5.3', 'glm-{version}', [5n, 3n]],
      ['deepseek-v4.1-flash', 'deepseek-v{version}-flash', [4n, 1n]],
      ['o4-mini', 'o{version}-mini', [4n]],
      ['gpt-6.2-sol', 'gpt-{version}-sol', [6n, 2n]],
      ['gemini-4-neon-low', 'gemini-{version}-neon-low', [4n]],
    ]) assert.deepEqual(modelFamily(id), { family, version }, id);
  });

  await h.test('aliases, date-only IDs, build-only IDs and hyphenated versions have no family', () => {
    assert.deepEqual(modelFamily('deepseek/deepseek-v4.1-flash-1017'), {
      family: 'deepseek/deepseek-v{version}-flash-1017', version: [4n, 1n],
    });
    assert.equal(newestSibling('model-4-0813', ['model-5-0813', 'model-6-1017']), 'model-5-0813');
    assert.equal(newestSibling('model-4-2026-08-13', ['model-5-2026-08-13']), 'model-5-2026-08-13');
    for (const id of [
      'sonnet', 'opus', 'fable', 'claude-opus-5-5-high', 'model-1017', 'model-0813',
      'model-2026-08-13', 'model-2026.08.13', 'model-20260813-preview',
    ]) {
      assert.equal(modelFamily(id), null, id);
      assert.equal(newestSibling(id, [id + '-2']), null, id);
    }
  });

  await h.test('current defaults preserve the 1.3.0 output and share the models catalog source', () => {
    config();
    stubCatalog('agy', 'Fetching available models...\n' + agy + '\tNeon (low)\n');
    stubCatalog('command-code', 'Available models · 1 model\n' + commandCode + '  GLM 5.3\n');
    assert.deepEqual(doctor(), ['agy models', 'command-code --list-models']);
    const menu = JSON.parse(ok(h.run(['models', 'agy', '--json'])).out);
    assert.deepEqual(menu.agy.models.map(({ id }) => id), [agy]);
    assert.deepEqual(readFileSync(callsPath, 'utf8').trim().split('\n').sort(),
      ['agy --help', 'agy models', 'agy models', 'command-code --list-models']);
  });

  await h.test('a missing default takes precedence over any newer sibling and opt-out skips all listings', () => {
    config({ agy: { model: agy } });
    stubCatalog('agy', 'gemini-5-neon-low\n');
    const missing = `default: agy ${agy} is not in the backend's catalog (cli-relay models agy)\n`;
    assert.deepEqual(doctor(golden + missing), ['agy models']);
    assert.deepEqual(doctor(golden, { args: ['--no-default-check'] }), []);
  });

  await h.test('doctor compares full model IDs without regard to case and prints the sibling as listed', () => {
    const newer = 'Z-AI/GLM-5.4';
    stubCatalog('command-code', 'Z-AI/GLM-5.3\n' + newer + '\n');
    config({ 'command-code': { model: commandCode } });
    assert.deepEqual(doctor(golden + `default: command-code ${commandCode} has a newer sibling ${newer}\n`),
      ['command-code --list-models']);

    config({ 'command-code': { model: 'GLM-5.3' } });
    const missing = "default: command-code GLM-5.3 is not in the backend's catalog (cli-relay models command-code)\n";
    assert.deepEqual(doctor(golden + missing), ['command-code --list-models']);
  });

  await h.test('a catalog with a larger size variant produces no default notice', () => {
    config(Object.fromEntries(sizeVariants.map(([backend, model]) => [backend, { model }])));
    for (const [backend, model, larger] of sizeVariants) {
      stubCatalog(backend, `${model}\n${larger}\n`);
      const menu = JSON.parse(ok(h.run(['models', backend, '--json'])).out);
      assert.deepEqual(menu[backend].models.map(({ id }) => id), [model, larger]);
    }
    assert.deepEqual(doctor(), []);
  });

  await h.test('doctor reports one newer sibling and compares agy effort variants as dispatch does', () => {
    config({ agy: { model: agy, effort: 'high' } });
    stubCatalog('agy', 'gemini-4-neon-high\ngemini-7-neon-low\n');
    assert.deepEqual(doctor(), ['agy models']);
    stubCatalog('agy', 'gemini-4-neon-high\ngemini-5-neon-high\ngemini-7-neon-low\n');
    assert.deepEqual(doctor(golden + `default: agy ${agy} has a newer sibling gemini-5-neon-high\n`),
      ['agy models']);
    stubCatalog('agy', agy + '\ngemini-5-neon-low\n');
    assert.deepEqual(doctor(golden + `default: agy ${agy} has a newer sibling gemini-5-neon-low\n`),
      ['agy models']);
    config({ agy: { model: 'Gemini-4-Neon-Low', effort: 'high' } });
    stubCatalog('agy', 'gemini-4-neon-LOW\n');
    assert.deepEqual(doctor(), ['agy models']);
  });

  await h.test('listings run once each and concurrently, with notices ordered after archive', () => {
    config();
    h.seed({ old: { created_iso: '2000-01-01T00:00:00.000Z' } });
    stubCatalog('agy', agy + '\ngemini-4.10-neon-low\ngemini-4.9-neon-low\n', `
const waiting = setInterval(() => {
  if (fs.readFileSync(calls, 'utf8').includes('command-code --list-models')) {
    clearInterval(waiting);
    emit();
  }
}, 10);
`);
    stubCatalog('command-code', commandCode + '\nz-ai/glm-5.4\n');
    const out = golden +
      'archive: 1 eligible thread(s) (cli-relay archive)\n' +
      `default: agy ${agy} has a newer sibling gemini-4.10-neon-low\n` +
      `default: command-code ${commandCode} has a newer sibling z-ai/glm-5.4\n`;
    assert.deepEqual(doctor(out, { env: { CLI_RELAY_DISCOVERY_TIMEOUT_MS: '3000' } }),
      ['agy models', 'command-code --list-models']);
    h.seed({});
  });

  await h.test('an absent alias stays quiet even when models shows a readable catalog', () => {
    config({
      agy: { model: 'sonnet' }, 'command-code': { model: commandCode },
    });
    stubCatalog('agy', agy + '\n');
    stubCatalog('command-code', 'z-ai/glm-5.4\n');
    const { agy: menu } = JSON.parse(ok(h.run(['models', 'agy', '--json'])).out);
    assert.deepEqual(menu.models.map(({ id }) => id), [agy]);
    const missing = `default: command-code ${commandCode} is not in the backend's catalog (cli-relay models command-code)\n`;
    assert.deepEqual(doctor(golden + missing), ['command-code --list-models']);
  });

  await h.test('hyphenated defaults and backends without catalogs stay quiet', () => {
    config({ agy: { model: 'claude-opus-5-5-high' }, 'claude-code': { model: 'model-4' } });
    assert.deepEqual(doctor(), []);
  });

  await h.test('doctor reports a Codex default missing from the model cache', () => {
    config({ codex: { model: codex } });
    mkdirSync(cacheDir);
    stubCatalog('codex', '');
    writeFileSync(cachePath, '{"models":["gpt-6.2-sol"]}');
    const missing = `default: codex ${codex} is not in the backend's catalog (cli-relay models codex)\n`;
    assert.deepEqual(doctor(golden + missing), []);
  });

  await h.test('doctor checks the same readable Codex cache as models and reports a newer sibling', () => {
    config({ codex: { model: codex } });
    writeFileSync(cachePath, JSON.stringify({ models: [{ slug: codex }, { slug: 'gpt-6.2-sol' }] }));
    const { codex: menu } = JSON.parse(ok(h.run(['models', 'codex', '--json'])).out);
    assert.deepEqual(menu.models.map(({ id }) => id), [codex, 'gpt-6.2-sol']);
    assert.deepEqual(doctor(golden + `default: codex ${codex} has a newer sibling gpt-6.2-sol\n`), []);
    assert.deepEqual(doctor(golden, { args: ['--no-default-check'] }), []);
  });

  await h.test('a missing, unreadable or empty Codex cache produces no notice', () => {
    config({ codex: { model: codex } });
    rmSync(cachePath);
    assert.deepEqual(doctor(), []);
    mkdirSync(cachePath);
    assert.deepEqual(doctor(), []);
    rmSync(cachePath, { recursive: true });
    for (const cache of ['', '{"models":[]}']) {
      writeFileSync(cachePath, cache);
      assert.deepEqual(doctor(), []);
    }
  });

  await h.test('nonzero, empty, unparseable, timed out and missing listing commands stay quiet', () => {
    config({ agy: { model: agy } });
    stubCatalog('agy', 'gemini-5-neon-low\n', 'emit(); console.error("failed"); process.exitCode = 2;');
    assert.deepEqual(doctor(), ['agy models']);
    for (const output of ['', 'Fetching available models...\nModels:\n---\n']) {
      stubCatalog('agy', output);
      assert.deepEqual(doctor(), ['agy models']);
    }
    stubCatalog('agy', '', 'setInterval(() => {}, 1000);');
    assert.deepEqual(doctor(golden, { env: { CLI_RELAY_DISCOVERY_TIMEOUT_MS: '800' } }), ['agy models']);
    writeFileSync(join(h.bin, 'agy'), `#!${join(h.bin, 'missing-interpreter')}\n`);
    assert.deepEqual(doctor(), []);
  });

  await h.test('a signal during the default check keeps the existing diagnostic and exit code', async () => {
    config({ agy: { model: agy } });
    stubCatalog('agy', '', 'setInterval(() => {}, 1000);');
    writeFileSync(callsPath, '');
    const running = h.start(['doctor'], { CLI_RELAY_DISCOVERY_TIMEOUT_MS: '6000' });
    try {
      await until(() => readFileSync(callsPath, 'utf8') === 'agy models\n');
    } finally {
      running.child.kill('SIGTERM');
      await running.done;
    }
    assert.equal(running.code, 143);
    assert.equal(running.out, golden);
    assert.equal(running.err, '\ncli-relay: SIGTERM received, nothing spawned yet — exiting.\n');
  });

  await h.test('unavailable backends are skipped and the doctor gate still exits 0 or 1', () => {
    rmSync(join(h.bin, 'agy'));
    const partial = h.run(['doctor', '--no-default-check']);
    assert.equal(partial.code, 0);
    assert.match(partial.out, /^agy: unavailable /m);
    assert.deepEqual(doctor(partial.out), []);
    for (const name of ['codex', 'claude', 'command-code']) rmSync(join(h.bin, name));
    const none = h.run(['doctor', '--no-default-check']);
    assert.equal(none.code, 1);
    assert.deepEqual(doctor(none.out, { code: 1 }), []);
  });
} finally {
  h.finish();
}
