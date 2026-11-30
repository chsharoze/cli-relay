import assert from 'node:assert/strict';
import cp, { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, ok, until } from './fixtures/interop-harness.mjs';
import { pidAlive, processStartedIso, safeRunPid } from '../src/core/run-state.mjs';
const h = harness('cancel-regressions');
const children = new Set();
function start(file, args = []) {
  const child = spawn(process.execPath, [file, ...args], { env: h.env, detached: true, stdio: 'ignore' });
  children.add(child);
  child.done = new Promise((resolve) => child.on('close', resolve));
  return child;
}
async function backend() {
  const file = join(h.bin,'backend');
  h.executable('backend', `require('node:fs').writeFileSync(process.env.HOME+'/backend-'+process.pid,'ready');setInterval(()=>{},1000);`);
  const child = start(file);
  await until(()=>existsSync(join(h.home,'backend-'+child.pid)));
  return child;
}
async function wrapper(thread, behavior = '') {
  h.executable('cli-relay.mjs', `import fs from 'node:fs';import path from 'node:path';
    process.on('SIGTERM',()=>{${behavior}});
    fs.writeFileSync(process.env.HOME+'/wrapper-'+process.pid,'ready');setInterval(()=>{},1000);`);
  const child = start(join(h.bin,'cli-relay.mjs'), ['agy',thread,'fresh','p']);
  await until(()=>existsSync(join(h.home,'wrapper-'+child.pid)));
  return child;
}
function record(b, w, extra={}) {
  return {backend:'agy',status:'running',run_started_iso:new Date().toISOString(),run:{
    pid:b.pid,wrapper_pid:w.pid,started_iso:new Date().toISOString(),wrapper_started_iso:w.pid===2147483647?null:processStartedIso(w.pid),...extra}};
}
async function stop(child) { try {process.kill(-child.pid,'SIGKILL');}catch{} await child.done; }
function injectedCancel(thread, patch) {
  const code=`import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';${patch}
    syncBuiltinESMExports();const {cmdCancel}=await import(${JSON.stringify(new URL('../src/commands/cancel.mjs',import.meta.url).href)});
    await cmdCancel([${JSON.stringify(thread)}]);`;
  return spawnSync(process.execPath,['--input-type=module','-e',code],{env:h.env,encoding:'utf8',timeout:15000});
}
try {
  h.config({SPAWN_KILL_GRACE_MS:50});
  await h.test('real ps verifies wrapper start and routed thread; command lookalikes fail closed',async()=>{
    const b=await backend(),w=await wrapper('guard');
    assert.equal(safeRunPid(w.pid,processStartedIso(w.pid),true,'guard'),true);
    assert.equal(safeRunPid(w.pid,'2000-01-01T00:00:00Z',true,'guard'),false);
    assert.equal(safeRunPid(w.pid,processStartedIso(w.pid),true,'other'),false);
    await stop(w);
    await stop(b);
    const fake=spawn(process.execPath,['-e','setInterval(()=>{},1000)','cli-relay.mjs','agy','guard','fresh','p'],{stdio:'ignore',detached:true});
    children.add(fake);fake.done=new Promise((r)=>fake.on('close',r));
    assert.equal(safeRunPid(fake.pid,processStartedIso(fake.pid),true,'guard'),false);
    await stop(fake);
  });
  await h.test('force only overrides backend guard and never signals a reused live wrapper',async()=>{
    const b=await backend(),w=await wrapper('other-thread');
    h.seed({t:record(b,w,{started_iso:'2000-01-01T00:00:00Z'})});
    ok(h.run(['cancel','t']),1);assert.equal(pidAlive(w.pid),true);assert.equal(pidAlive(b.pid),true);
    ok(h.run(['cancel','t','--force']));await b.done;
    assert.equal(pidAlive(w.pid),true);assert.equal(h.sessions().t.status,'ready');
    await stop(w);
  });
  await h.test('CANCEL_TIMEOUT leaves an unresponsive verified wrapper and running record intact',async()=>{
    const b=await backend(),w=await wrapper('timeout');h.seed({timeout:record(b,w)});
    const started=Date.now(),r=ok(h.run(['cancel','timeout']),1);
    assert.match(r.err,/still running after 10 s/);assert.ok(Date.now()-started>=10000);
    assert.equal(h.sessions().timeout.status,'running');assert.equal(pidAlive(w.pid),true);
    await stop(w);await stop(b);
  });
  await h.test('a natural completion and a replaced run are not reported as cancelled',async()=>{
    for (const replaced of [false,true]) {
      const b=await backend();
      const behavior=`const p=path.join(process.env.HOME,'.cli-relay','sessions.json');const m=JSON.parse(fs.readFileSync(p));
        m.sessions.race=${JSON.stringify(replaced?{backend:'agy',status:'running',run_started_iso:'replacement',run:{pid:1}}:{backend:'agy',status:'ready',last_exit_code:0,last_cancelled_by_wrapper:false})};fs.writeFileSync(p,JSON.stringify(m));`;
      const w=await wrapper('race',behavior);h.seed({race:record(b,w)});
      const r=ok(h.run(['cancel','race']));
      assert.doesNotMatch(r.out,/cancelled/);assert.match(r.out,replaced?/was replaced/:/finished before cancel took effect/);
      await stop(w);await stop(b);
    }
  });
  await h.test('a zombie wrapper uses orphan recovery; ESRCH during wrapper signalling also recovers',async()=>{
    for (const kind of ['zombie','esrch']) {
      const b=await backend(),w=await wrapper('recovery');h.seed({recovery:record(b,w)});
      const patch=kind==='zombie'
        ? `process.kill(${w.pid},'SIGKILL');let sawZombie=false;const deadline=Date.now()+2000;
          while(Date.now()<deadline){const stat=cp.execFileSync('ps',['-o','stat=','-p','${w.pid}'],{encoding:'utf8'});if(stat.includes('Z')){sawZombie=true;break;}}
          if(!sawZombie)throw new Error('zombie not observed');console.log('observed zombie');`
        : `const kill=process.kill;process.kill=(pid,signal)=>{if(pid===${w.pid}&&signal==='SIGTERM')throw Object.assign(new Error('gone'),{code:'ESRCH'});return kill(pid,signal)};`;
      const r=injectedCancel('recovery',patch);assert.equal(r.status,0,r.stderr);await b.done;
      if(kind==='esrch')assert.equal(pidAlive(w.pid),true);else assert.match(r.stdout,/observed zombie/);
      assert.equal(h.sessions().recovery.last_cancelled_by_wrapper,false);
      await stop(w);
    }
  });
  await h.test('legacy running record requires force to clear missing PID metadata',()=>{
    h.seed({legacy:{backend:'agy',status:'running'}});ok(h.run(['cancel','legacy']),1);
    ok(h.run(['cancel','legacy','--force']));assert.equal(h.sessions().legacy.status,'ready');
    assert.equal(h.sessions().legacy.run,undefined);
  });
  await h.test('orphan grace releases the map lock and rechecks the session before recording',async()=>{
    h.config({SPAWN_KILL_GRACE_MS:1500});
    h.executable('stubborn',`const fs=require('node:fs');process.on('SIGTERM',()=>fs.writeFileSync(process.env.HOME+'/termed','yes'));fs.writeFileSync(process.env.HOME+'/stubborn-ready','yes');setInterval(()=>{},1000);`);
    const b=start(join(h.bin,'stubborn'));await until(()=>existsSync(join(h.home,'stubborn-ready')));
    const w={pid:2147483647};h.seed({orphan:record(b,w)});
    const c=h.start(['cancel','orphan']);await until(()=>existsSync(join(h.home,'termed')));
    const before=Date.now();ok(h.run(['reset','orphan']));ok(h.run(['agy','orphan','fresh','p']));
    assert.ok(Date.now()-before<1200,'grace must not hold the map lock');
    assert.equal(c.code,undefined,'cancel should still be waiting through grace');
    await c.done;assert.equal(c.code,0,c.err);await b.done;
    assert.equal(h.sessions().orphan.native_session_id,'stub-id');assert.equal(h.sessions().orphan.confirmed,true);
  });
} finally {
  for(const c of children) {try{process.kill(-c.pid,'SIGKILL');}catch{}}
  await Promise.all([...children].map((c)=>c.done));
  h.finish();
}
