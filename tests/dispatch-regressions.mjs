import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, ok, until } from './fixtures/interop-harness.mjs';
const h=harness('dispatch-regressions');
const ledger=()=>readFileSync(join(h.state,'ledger.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
function preloaded(args,patch) {
  const code=`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
    const mapPath=${JSON.stringify(h.mapPath)};${patch}
    syncBuiltinESMExports();process.argv=[process.execPath,${JSON.stringify(h.route)},...${JSON.stringify(args)}];
    await import(${JSON.stringify(h.route)});`;
  const r=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:h.scratch,env:h.env,encoding:'utf8',timeout:15000});
  if(r.error)throw r.error;
  return {code:r.status,out:r.stdout,err:r.stderr};
}
let running;
try {
  await h.test('optional registration failure never terminates a healthy backend or changes output',()=>{
    h.seed({});h.executable('agy',`setTimeout(()=>console.log('{"conversation_id":"stub-id","response":"ok"}'),100);`);
    const baseline=ok(h.run(['agy','t','fresh','p']));h.seed({});
    const result=ok(preloaded(['agy','t','fresh','p'],`const rename=fs.renameSync;let failed=false;
      fs.renameSync=(a,b)=>{if(b===mapPath&&!failed&&JSON.parse(fs.readFileSync(a,'utf8')).sessions.t?.run){failed=true;throw new Error('registration failed')};return rename(a,b)};`));
    assert.equal(result.out,baseline.out);assert.equal(result.err,baseline.err);
    assert.equal(h.sessions().t.status,'ready');assert.equal(h.sessions().t.run,undefined);
    assert.equal(ledger().at(-1).outcome,'confirmed');
  });
  await h.test('cleanup failure cannot mask the original error or skip the failed ledger entry',()=>{
    h.seed({});h.executable('agy',`setTimeout(()=>{require('node:fs').writeFileSync(process.env.HOME+'/done','yes');console.log('{"conversation_id":"id","response":"ok"}');},100);`);
    const before=ledger().length;
    const result=ok(preloaded(['agy','t','fresh','p'],`const read=fs.readFileSync;
      fs.readFileSync=(p,...args)=>{if(p===mapPath&&fs.existsSync(process.env.HOME+'/done'))throw new Error('original map read failure');return read(p,...args)};`),1);
    assert.match(result.err,/original map read failure/);assert.doesNotMatch(result.err,/UnhandledPromiseRejection|at file:/);
    assert.equal(ledger().length,before+1);assert.equal(ledger().at(-1).outcome,'failed');
  });
  await h.test('SIGINT and SIGTERM between CS1 and spawn preserve signal exit codes and clear stale run',()=>{
    for(const [signal,code] of [['SIGINT',130],['SIGTERM',143]]) {
      h.seed({t:{backend:'agy',status:'running',run_started_iso:'2000-01-01T00:00:00Z',run:{pid:123,wrapper_pid:456}}});
      const result=ok(preloaded(['agy','t','fresh','p'],`const rename=fs.renameSync;let sent=false;
        fs.renameSync=(a,b)=>{const result=rename(a,b);if(a===mapPath+'.lock'&&String(b).includes('.release.')&&!sent){
          const s=JSON.parse(fs.readFileSync(mapPath,'utf8')).sessions.t;if(s.run)throw new Error('stale run survived CS1');
          sent=true;process.emit('${signal}');}return result};`),code);
      assert.match(result.err,/dispatch interrupted/);assert.equal(h.sessions().t.status,'ready');
      assert.equal(h.sessions().t.run,undefined);assert.equal(h.sessions().t.last_signal,signal);
    }
  });
  await h.test('forced second signal clears run when possible and bounds failed cleanup under contention',async()=>{
    for(const contention of [false,true]) {
      h.seed({});rmSync(join(h.home,'termed'),{force:true});rmSync(join(h.home,'ready'),{force:true});
      h.config({SPAWN_TIMEOUT_MS:10000,SPAWN_KILL_GRACE_MS:3000});
      h.executable('agy',`const fs=require('node:fs');process.on('SIGTERM',()=>fs.writeFileSync(process.env.HOME+'/termed','yes'));fs.writeFileSync(process.env.HOME+'/ready','yes');setInterval(()=>{},1000);`);
      running=h.start(['--steps','agy','force','fresh','p']);await until(()=>h.sessions().force?.run);
      await until(()=>existsSync(join(h.home,'ready')));
      if(contention){mkdirSync(h.mapPath+'.lock');writeFileSync(join(h.mapPath+'.lock','holder.json'),JSON.stringify({pid:process.pid,ts:Date.now()}));}
      running.child.kill('SIGINT');await until(()=>existsSync(join(h.home,'termed')));
      const start=Date.now();running.child.kill('SIGINT');const result=await running.done;
      assert.equal(result.code,130,result.err);assert.ok(Date.now()-start<1500,'force must not wait for the normal lock deadline');
      assert.equal(result.out,'');assert.doesNotMatch(result.err,/UnhandledPromiseRejection|at file:/);
      assert.match(result.err,/STEP backend fail cancelled/);
      if(contention)rmSync(h.mapPath+'.lock',{recursive:true,force:true});
      else {assert.equal(h.sessions().force.status,'ready');assert.equal(h.sessions().force.run,undefined);}
    }
  });
}finally {
  try{for(const s of Object.values(h.sessions()))if(s.run?.pid)process.kill(-s.run.pid,'SIGKILL');}catch{}
  running?.child.kill('SIGKILL');h.finish();
}
