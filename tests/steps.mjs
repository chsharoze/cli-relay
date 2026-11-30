import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, ok, until } from './fixtures/interop-harness.mjs';
const h = harness('steps');
const call = (flags=[], env={}) => h.run([...flags,'agy','t','fresh','p'],env);
const success = ['STEPS dispatch,backend,record','STEP dispatch start','STEP dispatch done gemini-3.8-flash-medium null','STEP backend start','STEP backend done','STEP record done',''].join('\n');
try {
  await h.test('flag, env and config opt in; default output stays identical', () => {
    const plain = ok(call()); assert.equal(plain.err,'');
    for (const [flags,env,config] of [[['--steps'],{},{}],[[],{CLI_RELAY_STEPS:'1'},{}],[[],{},{steps:true}]]) {
      h.seed({}); h.config(config);
      const result=ok(call(flags,env));
      assert.equal(result.out,plain.out);
      assert.equal(result.err,success);
    }
    for (const value of ['0','true','']) { h.seed({});h.config({steps:false});assert.equal(ok(call([],{CLI_RELAY_STEPS:value})).err,''); }
    h.seed({}); assert.equal(ok(h.run(['agy','literal','fresh','--steps'])).err,'');
  });
  await h.test('refusals emit dispatch fail for in-flight, unconfirmed and cwd mismatch', () => {
    const cases = [
      [{backend:'agy',status:'running',run_started_iso:new Date().toISOString()},'fresh','RUN_IN_FLIGHT'],
      [{backend:'agy'},'resume','NO_CONFIRMED_SESSION'],
      [{backend:'agy',confirmed:true,native_session_id:'id',binding:{cwd:'/'}},'resume','RESUME_BINDING_MISMATCH'],
    ];
    for(const [record,mode,reason] of cases) {
      h.seed({t:record});
      assert.match(ok(h.run(['--steps','agy','t',mode,'p']),1).err,new RegExp(`STEP dispatch fail ${reason}`));
    }
  });
  await h.test('nonzero, timeout and cancellation have separate backend failure lines', async () => {
    h.seed({});h.executable('agy','process.exitCode=7;');
    assert.match(ok(call(['--steps']),1).err,/STEP backend fail exit 7\nSTEP record done/);
    h.seed({});h.executable('agy','setInterval(()=>{},1000);');
    h.config({SPAWN_TIMEOUT_MS:150,SPAWN_KILL_GRACE_MS:20});
    assert.match(ok(call(['--steps']),1).err,/STEP backend fail timeout\nSTEP record done/);
    h.config({SPAWN_TIMEOUT_MS:10000,SPAWN_KILL_GRACE_MS:20});
    const running=h.start(['--steps','agy','cancel','fresh','p']);
    await until(()=>h.sessions().cancel?.run);
    running.child.kill('SIGTERM');
    const result=await running.done;
    assert.equal(result.code,143);
    assert.match(result.err,/STEP backend fail cancelled\nSTEP record done/);
  });
  await h.test('record failure reports removed session; dry run stops after dispatch', () => {
    h.executable('agy', `require('node:fs').writeFileSync(require('node:path').join(process.env.HOME,'.cli-relay','sessions.json'),'{"version":1,"sessions":{}}'); console.log('{"conversation_id":"id","response":"ok"}');`);
    const result=ok(call(['--steps']));
    assert.match(result.err,/STEP record fail session changed/);
    const preview=ok(h.run(['--steps','--dry-run','agy','preview','fresh','p']));
    assert.equal(preview.err,success.split('\n').slice(0,3).join('\n')+'\n');
  });
  await h.test('usage errors, empty answers and throwing argv each end their started step',()=>{
    const usage=ok(h.run(['--steps']),2);assert.match(usage.err,/STEP dispatch start\nSTEP dispatch fail USAGE/);
    h.seed({});h.executable('agy',`console.log('{"conversation_id":"id","response":null}');`);
    const empty=ok(call(['--steps']),3);assert.match(empty.err,/STEP backend start\nSTEP backend fail exit 1\nSTEP record done/);
    const dir=join(h.state,'adapters');mkdirSync(dir);
    writeFileSync(join(dir,'throwing.mjs'),`export default {name:'throwing',env:[],fresh:()=>{throw new Error('bad argv')},parse:()=>({})}`);
    const broken=ok(h.run(['--steps','throwing','broken','fresh','p']),1);
    assert.match(broken.err,/STEP backend start\nSTEP backend fail exit 1/);
  });
} finally { h.finish(); }
