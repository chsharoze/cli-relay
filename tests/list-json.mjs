import assert from 'node:assert/strict';
import { harness, ok } from './fixtures/interop-harness.mjs';
const h = harness('list');
const keys = 'thread backend status confirmed native_session_id turn_count created_iso last_run_iso run_started_iso last_exit_code last_signal last_timed_out consecutive_resume_failures last_model last_effort cwd owner last_driver run last_usage usage_total archived'.split(' ');
const list = (...args) => JSON.parse(ok(h.run(['list','--json',...args])).out);
try {
  await h.test('empty JSON contract and exact keys with nulls for legacy records', () => {
    assert.deepEqual(list(), {contract:1,threads:[]});
    h.seed({old:{backend:'agy'}, a:{backend:'codex',confirmed:false,status:'ready',binding:{cwd:'/a'},owner:{id:'a'},last_driver:{id:'b'}}});
    const result = list();
    assert.equal(result.contract,1);
    assert.equal(result.threads.length,2);
    for (const row of result.threads) assert.deepEqual(Object.keys(row),keys);
    const old = result.threads.find((x)=>x.thread==='old');
    for (const key of keys.filter((k)=>!['thread','backend','archived'].includes(k))) assert.equal(old[key],null,key);
    assert.equal(old.archived,false);
    assert.equal(result.threads[0].cwd,'/a');
    assert.equal(result.threads[0].confirmed,false);
  });
  await h.test('owner, me, status and combined filters apply to JSON and table', () => {
    for (const owner of ['a','b']) assert.deepEqual(list('--owner',owner).threads.map((t)=>t.thread),['a']);
    assert.deepEqual(list('--owner','me').threads,[]);
    const me = JSON.parse(ok(h.run(['list','--json','--owner','me'],{CLI_RELAY_OWNER:'b'})).out);
    assert.equal(me.threads[0].thread,'a');
    assert.equal(list('--status','running').threads.length,0);
    assert.equal(list('--owner','b','--status','ready').threads.length,1);
    assert.equal(list('--archived').threads.length,2);
    const plain = ok(h.run(['list','--owner','b','--status','ready'])).out;
    assert.match(plain,/codex/); assert.doesNotMatch(plain,/agy/);
    assert.match(ok(h.run(['list','--owner','missing'])).out,/no threads recorded/);
    assert.match(ok(h.run(['list'])).out,/agy/);
    assert.equal(list('--owner=b', '--status=ready').threads.length, 1);
    for (const args of [['--json','--owenr=b'], ['--owner=b','--typo'], ['--status=ready','--typo'], ['--archived','--typo'], ['--json','--owner='], ['--json','--status=']]) ok(h.run(['list',...args]),2);
    ok(h.run(['list','--old-ignored-flag']));
    for (const arg of ['--owner','--status']) ok(h.run(['list',arg]),2);
  });
} finally { h.finish(); }
