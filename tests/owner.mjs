import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordDriver, resolveDriver, validOwner } from '../src/core/driver.mjs';
import { harness, ok } from './fixtures/interop-harness.mjs';
const h = harness('owner');
try {
  await h.test('identity validation and precedence', () => {
    for (const bad of ['', 'x'.repeat(201), 'a\nb', '\x7f', '\x80']) assert.equal(validOwner(bad), false);
    assert.equal(validOwner('😀'.repeat(200)), true);
    assert.deepEqual(resolveDriver('flag', { CLI_RELAY_OWNER: 'env' }), {kind:'flag', id:'flag'});
    assert.deepEqual(resolveDriver(undefined, {CLI_RELAY_OWNER:'env', CLAUDE_CODE_SESSION_ID:'cc'}), {kind:'env', id:'env'});
    assert.deepEqual(resolveDriver(undefined, {CLI_RELAY_OWNER:'bad\n', CLAUDE_CODE_SESSION_ID:'cc'}), {kind:'claude-code', id:'cc'});
    assert.equal(resolveDriver(undefined, {}), null);
  });
  await h.test('fresh owner, resumed last driver, fresh replacement and clearing', () => {
    ok(h.run(['--owner', 'first', 'agy', 't', 'fresh', 'p'], {CLI_RELAY_OWNER:'ignored'}));
    const owner = h.sessions().t.owner;
    assert.deepEqual(owner, {kind:'flag',id:'first',cwd:h.scratch,set_iso:h.sessions().t.run_started_iso});
    ok(h.run(['agy', 't', 'resume', 'p'], {CLAUDE_CODE_SESSION_ID:'second'}));
    assert.deepEqual(h.sessions().t.owner, owner);
    assert.equal(h.sessions().t.last_driver.kind, 'claude-code');
    ok(h.run(['agy', 't', 'resume', 'p']));
    assert.equal(h.sessions().t.last_driver, undefined);
    assert.deepEqual(h.sessions().t.owner, owner);
    ok(h.run(['--owner=new', 'agy', 't', 'fresh', 'p']));
    assert.equal(h.sessions().t.owner.id, 'new');
    ok(h.run(['agy', 't', 'fresh', 'p'], {CLI_RELAY_OWNER:'bad\n'}));
    assert.equal(h.sessions().t.owner, undefined);
    assert.equal(h.sessions().t.last_driver, undefined);
    const ledger = readFileSync(join(h.state,'ledger.jsonl'),'utf8');
    for (const line of ledger.trim().split('\n')) {
      assert.equal(Object.hasOwn(JSON.parse(line),'owner'),false);
      assert.equal(Object.hasOwn(JSON.parse(line),'last_driver'),false);
    }
  });
  await h.test('invalid flags exit 2; post-verb flags are literal; previews write nothing', () => {
    for (const flags of [['--owner='], ['--owner','a\nb'], ['--owner','x'.repeat(201)], ['--owner=a','--owner=b'], ['--owner','--dry-run']]) {
      ok(h.run([...flags,'agy','bad','fresh','p']),2);
      assert.equal(h.sessions().bad, undefined);
    }
    ok(h.run(['agy','t','--owner']),2);
    const preview = ok(h.run(['--owner=driver','--print-command','agy','preview','fresh','--owner','literal']));
    assert.equal(JSON.parse(preview.out).at(-1),'--owner literal');
    assert.equal(h.sessions().preview,undefined);
    const plain = ok(h.run(['agy','literal','fresh','--owner','literal']));
    assert.equal(plain.err,'');
    assert.equal(h.sessions().literal.owner,undefined);
    ok(h.run(['--owner=--driver','agy','dash','fresh','p']));
    assert.equal(h.sessions().dash.owner.id,'--driver');
    assert.match(ok(h.run(['help'])).out,/--owner <id>/);
  });
} finally { h.finish(); }
