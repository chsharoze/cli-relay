import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, ok } from './fixtures/interop-harness.mjs';
const h=harness('archive');
const originalHome=process.env.HOME;
process.env.HOME=h.home;
const archivePath=join(h.state,'archive.json');
const archive=()=>JSON.parse(readFileSync(archivePath,'utf8'));
const old='2000-01-01T00:00:00.000Z';
const record={backend:'agy',status:'ready',confirmed:true,native_session_id:'id',created_iso:old,last_run_iso:old,
  pinned_facts:['load bearing'],owner:{id:'owner'},last_driver:{id:'driver'},usage_total:{input_tokens:9},extra:{keep:true}};
const seedArchive=(sessions)=>writeFileSync(archivePath,JSON.stringify({version:1,sessions}));
const jsonList=(...args)=>JSON.parse(ok(h.run(['list','--json',...args])).out).threads;
try {
  const {eligibleThreads}=await import('../src/core/archive-store.mjs');
  await h.test('eligibility requires old creation and newest activity; invalid dates and running stay live',()=>{
    const now=Date.parse('2026-12-01T00:00:00Z');
    const fresh='2026-11-30T00:00:00Z',boundary='2026-11-01T00:00:00Z';
    const sessions={old:record,running:{...record,status:'running'},recent:{...record,created_iso:fresh},
      active:{...record,last_run_iso:fresh},started:{...record,run_started_iso:fresh},
      missing:{last_run_iso:old},bad:{created_iso:'garbage'},numeric:{created_iso:0},
      boundary:{...record,last_run_iso:boundary},invalidActivity:{...record,last_run_iso:'bad'}};
    assert.deepEqual(eligibleThreads(sessions,30,now).map((x)=>x.thread),['invalidActivity','old']);
    assert.equal(eligibleThreads({old:record},0,now).length,1);
  });
  await h.test('dry run writes nothing; apply moves whole record in mode 0600 and leaves governance alone',()=>{
    h.seed({old:record,new:{...record,created_iso:new Date().toISOString()}});
    writeFileSync(join(h.state,'ledger.jsonl'),'ledger sentinel');
    writeFileSync(join(h.state,'approvals.json'),'loop sentinel');
    const before=readFileSync(h.mapPath);
    const dry=ok(h.run(['archive']));assert.match(dry.out,/old\tagy\t2000/);assert.match(dry.out,/1 eligible/);
    assert.deepEqual(readFileSync(h.mapPath),before);assert.equal(existsSync(archivePath),false);
    assert.match(ok(h.run(['doctor'])).out,/archive: 1 eligible/);
    ok(h.run(['archive','--apply']));assert.equal(h.sessions().old,undefined);
    const moved={...archive().sessions.old};assert.ok(Date.parse(moved.archived_iso));delete moved.archived_iso;
    assert.deepEqual(moved,record);assert.equal(statSync(archivePath).mode & 0o777,0o600);
    assert.equal(readFileSync(join(h.state,'ledger.jsonl'),'utf8'),'ledger sentinel');
    assert.equal(readFileSync(join(h.state,'approvals.json'),'utf8'),'loop sentinel');
    rmSync(join(h.state,'ledger.jsonl'));rmSync(join(h.state,'approvals.json'));
    assert.equal(jsonList().length,1);
    const all=jsonList('--archived','--owner','driver');assert.equal(all.length,2);assert.equal(all.find((x)=>x.thread==='old').archived,true);
    assert.match(ok(h.run(['list','--archived','--status','ready'])).out,/archived/);
    assert.doesNotMatch(ok(h.run(['doctor'])).out,/archive:/);
    for(const args of [['--older-than'],['--older-than','-1'],['--older-than','NaN'],['--older-than',' '],['--older-than','1e-9'],['--older-than','0x1'],['--older-than','1.5'],['--unknown']]) ok(h.run(['archive',...args]),2);
    assert.match(ok(h.run(['archive','--older-than','0'])).out,/1 eligible/);
  });
  await h.test('archived resume is one-line refusal, fresh proceeds; unarchive refuses live conflict',()=>{
    const result=ok(h.run(['agy','old','resume','p']),1);
    assert.equal(result.err.trim().split('\n').length,1);assert.match(result.err,/cli-relay unarchive old/);
    ok(h.run(['agy','old','fresh','p']));
    assert.equal(h.sessions().old.confirmed,true);assert.ok(archive().sessions.old);
    ok(h.run(['unarchive','old']),1);
    ok(h.run(['reset','old']));
    ok(h.run(['unarchive','old']));assert.deepEqual(h.sessions().old,record);assert.equal(archive().sessions.old,undefined);
    ok(h.run(['unarchive','missing']),1);ok(h.run(['unarchive']),2);
  });
  await h.test('archive name collisions preserve older record and existing collision aliases',()=>{
    const older={...record,archived_iso:'2001-01-01T00:00:00.000Z',extra:'older'};
    const alias=`old@${older.archived_iso}`;
    seedArchive({old:older,[alias]:{...older,extra:'oldest'}});h.seed({old:record});
    ok(h.run(['archive','--apply']));
    assert.equal(archive().sessions[alias].extra,'oldest');
    assert.equal(archive().sessions[alias+'@1'].extra,'older');
    assert.deepEqual(archive().sessions.old.extra,{keep:true});
    ok(h.run(['unarchive',alias]));assert.equal(h.sessions()[alias].extra,'oldest');
  });
  // Inject failure at the actual rename boundary, not in a duplicate algorithm.
  function failing(command,target) {
    const source=`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      const rename=fs.renameSync;fs.renameSync=(a,b)=>{if(b===${JSON.stringify(target)}) throw new Error('injected write failure');return rename(a,b)};
      syncBuiltinESMExports();const c=await import(${JSON.stringify(new URL('../src/commands/archive.mjs',import.meta.url).href)});
      try{await c.${command==='archive'?'cmdArchive':'cmdUnarchive'}(${JSON.stringify(command==='archive'?['--apply']:['old'])});process.exitCode=9}catch(e){if(!e.message.includes('injected write failure'))throw e;}`;
    const r=spawnSync(process.execPath,['--input-type=module','-e',source],{env:h.env,encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
  }
  await h.test('destination-first archive/unarchive failures leave originals or duplicates, never loss',()=>{
    h.seed({old:record});seedArchive({});
    failing('archive',archivePath);assert.deepEqual(h.sessions().old,record);assert.deepEqual(archive().sessions,{});
    failing('archive',h.mapPath);assert.deepEqual(h.sessions().old,record);assert.ok(archive().sessions.old);
    // Retry preserves the original archive entry without rotating identical copies.
    ok(h.run(['archive','--apply']));assert.equal(h.sessions().old,undefined);assert.equal(Object.keys(archive().sessions).length,1);
    failing('unarchive',h.mapPath);assert.ok(archive().sessions.old);assert.equal(h.sessions().old,undefined);
    failing('unarchive',archivePath);assert.deepEqual(h.sessions().old,record);assert.ok(archive().sessions.old);
  });
  await h.test('archive write errors and corruption cannot remove live records',()=>{
    h.seed({old:record});rmSync(archivePath);mkdirSync(archivePath);
    ok(h.run(['archive','--apply']),1);assert.deepEqual(h.sessions().old,record);
    rmSync(archivePath,{recursive:true});writeFileSync(archivePath,'{"version":2,"sessions":{}}');
    ok(h.run(['archive','--apply']),1);assert.deepEqual(h.sessions().old,record);
    assert.equal(ok(h.run(['list'])).err,'');
  });
}finally{
  if(originalHome===undefined)delete process.env.HOME;else process.env.HOME=originalHome;
  h.finish();
}
