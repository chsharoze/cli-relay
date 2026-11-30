import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, ok, until } from './fixtures/interop-harness.mjs';
const h = harness('cancel');
let running, orphan;
const listing = () => JSON.parse(ok(h.run(['list','--json'])).out).threads;
try {
  // Sandbox hosts may prohibit ps. Stub only process inspection; signals target
  // the real throwaway processes and process groups created by this test.
  h.executable('ps', `const args=process.argv.slice(2); if(args[1]==='command=') console.log('node ${h.route}'); else console.log(new Date().toString().replace(/ GMT.*/,''));`);
  h.config({ SPAWN_TIMEOUT_MS:10000, SPAWN_KILL_GRACE_MS:50 });
  h.executable('agy', `require('node:fs').writeFileSync(require('node:path').join(process.env.HOME,'backend-pid'),String(process.pid)); setInterval(()=>{},1000);`);
  await h.test('live run PIDs, read-time liveness and wrapper cancellation', async () => {
    running = h.start(['agy','t','fresh','p']);
    await until(()=>existsSync(h.mapPath) && h.sessions().t?.run && existsSync(join(h.home,'backend-pid')));
    const run = h.sessions().t.run;
    assert.equal(run.wrapper_pid,running.child.pid);
    assert.equal(run.pid,Number(readFileSync(join(h.home,'backend-pid'),'utf8')));
    assert.ok(Date.parse(run.started_iso));
    assert.equal(listing()[0].run.alive,true);
    ok(h.run(['cancel','t']));
    const result = await running.done;
    assert.equal(result.code,143,result.err);
    assert.equal(h.sessions().t.status,'ready');
    assert.equal(h.sessions().t.run,undefined);
    assert.equal(h.sessions().t.last_cancelled_by_wrapper,true);
    assert.equal(listing()[0].run,null);
    assert.match(ok(h.run(['cancel','t'])).out,/not running/);
    assert.match(ok(h.run(['cancel','missing'])).out,/not running/);
    ok(h.run(['cancel']),2);
  });
  await h.test('orphan backend is killed and stale run removed', async () => {
    orphan = spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});
    h.seed({orphan:{backend:'agy',status:'running',run:{pid:orphan.pid,wrapper_pid:2147483647,started_iso:new Date().toISOString()}}});
    assert.equal(listing()[0].run.alive,false);
    ok(h.run(['cancel','orphan']));
    await until(()=>orphan.exitCode!==null || orphan.signalCode!==null);
    assert.equal(h.sessions().orphan.last_cancelled_by_wrapper,false);
    assert.equal(h.sessions().orphan.last_signal,'SIGTERM');
    assert.equal(h.sessions().orphan.run,undefined);
  });
  await h.test('PID reuse guard refuses unrelated wrapper and stale backend; force is explicit', async () => {
    orphan = spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});
    h.executable('ps', `console.log(process.argv[3]==='command=' ? 'unrelated process' : 'Mon Jan 1 00:00:00 1990');`);
    const run = {pid:orphan.pid,wrapper_pid:orphan.pid,started_iso:'2000-01-01T00:00:00Z'};
    h.seed({unsafe:{status:'running',run}});
    assert.match(ok(h.run(['cancel','unsafe']),1).err,/cannot verify pid/);
    process.kill(orphan.pid,0);
    h.seed({unsafe:{status:'running',run:{...run,wrapper_pid:2147483647}}});
    ok(h.run(['cancel','unsafe']),1);
    ok(h.run(['cancel','unsafe','--force']));
    await until(()=>orphan.signalCode!==null);
    assert.equal(h.sessions().unsafe.status,'ready');
  });
  await h.test('success, spawn failure, timeout and interrupt remove run', async () => {
    h.executable('agy', `console.log('{"conversation_id":"id","response":"ok"}');`);
    ok(h.run(['agy','good','fresh','p']));
    assert.equal(h.sessions().good.run,undefined);
    rmSync(join(h.bin,'codex'));
    ok(h.run(['codex','failure','fresh','p']),1);
    assert.equal(h.sessions().failure.run,undefined);
    assert.equal(h.sessions().failure.status,'ready');
    h.executable('agy', 'setInterval(()=>{},1000);');
    h.config({SPAWN_TIMEOUT_MS:150,SPAWN_KILL_GRACE_MS:50});
    ok(h.run(['agy','timeout','fresh','p']),1);
    assert.equal(h.sessions().timeout.run,undefined);
    assert.equal(h.sessions().timeout.last_timed_out,true);
    h.config({SPAWN_TIMEOUT_MS:10000,SPAWN_KILL_GRACE_MS:50});
    running = h.start(['agy','interrupt','fresh','p']);
    await until(()=>h.sessions().interrupt?.run);
    running.child.kill('SIGINT');
    assert.equal((await running.done).code,130);
    assert.equal(h.sessions().interrupt.run,undefined);
  });
  await h.test('adapter argv and parse exceptions unwind running state and PIDs', () => {
    const dir=join(h.state,'adapters');mkdirSync(dir);
    for (const phase of ['argv','parse']) {
      writeFileSync(join(dir,'broken.mjs'), `export default {name:'broken',env:[],
        fresh:()=>{${phase==='argv' ? "throw new Error('argv failed');" : `return [${JSON.stringify(process.execPath)},'-e','console.log(1)'];`}},
        parse:()=>{throw new Error('parse failed');}};`);
      ok(h.run(['broken',phase,'fresh','p']),1);
      assert.equal(h.sessions()[phase].status,'ready');
      assert.equal(h.sessions()[phase].run,undefined);
    }
  });
} finally {
  try { for(const s of Object.values(h.sessions())) if(s.run?.pid) process.kill(-s.run.pid,'SIGKILL'); }catch{}
  running?.child.kill('SIGKILL');
  if (orphan && orphan.signalCode===null) { try {process.kill(-orphan.pid,'SIGKILL');}catch{} }
  h.finish();
}
