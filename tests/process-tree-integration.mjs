import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { harness, ok, until } from './fixtures/interop-harness.mjs';
import { pidAlive } from '../src/core/run-state.mjs';
const h=harness('tree-integration');
const children=new Set();
try {
  for(const mode of ['timeout','SIGINT','SIGTERM','force','cancel','orphan']) {
    await h.test(`${mode} terminates a descendant in a second process group after its leader exits`,async()=>{
      for(const f of ['desc.pid','leader.pid','desc-term'])rmSync(join(h.home,f),{force:true});
      h.seed({});h.config({SPAWN_TIMEOUT_MS:mode==='timeout'?1200:10000,SPAWN_KILL_GRACE_MS:250});
      h.executable('agy',`const {spawn}=require('node:child_process');const fs=require('node:fs');
        fs.writeFileSync(process.env.HOME+'/leader.pid',String(process.pid));
        process.on('SIGTERM',()=>process.exit(0));
        spawn(process.execPath,['-e',${JSON.stringify(`const fs=require('node:fs');process.on('SIGTERM',()=>fs.writeFileSync(process.env.HOME+'/desc-term','yes'));fs.writeFileSync(process.env.HOME+'/desc.pid',String(process.pid));setInterval(()=>{},1000);`)}],{detached:true,stdio:'ignore'});
        setInterval(()=>{},1000);`);
      let running,orphan,desc;
      try {
        if(mode==='orphan') {
          orphan=spawn(process.execPath,[join(h.bin,'agy')],{env:h.env,detached:true,stdio:'ignore'});
          children.add(orphan);orphan.done=new Promise((r)=>orphan.on('close',r));
        } else running=h.start(['agy','tree','fresh','p']);
        await until(()=>existsSync(join(h.home,'desc.pid')));
        desc=Number(readFileSync(join(h.home,'desc.pid'),'utf8'));
        assert.equal(pidAlive(desc),true);
        if(mode==='orphan') {
          h.seed({tree:{backend:'agy',status:'running',run_started_iso:new Date().toISOString(),run:{pid:orphan.pid,wrapper_pid:2147483647,started_iso:new Date().toISOString()}}});
          ok(h.run(['cancel','tree']));await orphan.done;
        } else {
          await until(()=>h.sessions().tree?.run);
          if(mode==='cancel')ok(h.run(['cancel','tree']));
          else if(mode!=='timeout') {
            running.child.kill(mode==='force'?'SIGINT':mode);
            if(mode==='force') {await until(()=>existsSync(join(h.home,'desc-term')));running.child.kill('SIGINT');}
          }
          const result=await running.done;
          assert.equal(result.code,mode==='SIGTERM'||mode==='cancel'?143:mode==='timeout'?1:130,result.err);
        }
        await until(()=>!pidAlive(desc));
        assert.equal(h.sessions().tree.status,'ready');assert.equal(h.sessions().tree.run,undefined);
      } finally {
        if(desc){try{process.kill(-desc,'SIGKILL');}catch{}}
        if(orphan){try{process.kill(-orphan.pid,'SIGKILL');}catch{}}
        if(running && running.code===undefined)running.child.kill('SIGKILL');
      }
    });
  }
}finally {
  for(const child of children){try{process.kill(-child.pid,'SIGKILL');}catch{}}
  await Promise.all([...children].map((c)=>c.done));h.finish();
}
