import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJsonResult } from '../src/core/parse-json-result.mjs';
import { normalizeUsage, recordUsage } from '../src/core/usage.mjs';
import { harness, ok } from './fixtures/interop-harness.mjs';
const h=harness('usage');
try {
  await h.test('optional JSON/NDJSON extractor normalizes numeric fields and preserves old parse shape',()=>{
    const fields={id:'id',answer:'answer'};
    const data={id:'id',answer:'ok',meter:{input_tokens:0,output_tokens:2,cached_input_tokens:1,total_tokens:3,cost_usd:0.02,secret:42}};
    const expected={input_tokens:0,output_tokens:2,cached_input_tokens:1,total_tokens:3,cost_usd:0.02};
    assert.deepEqual(parseJsonResult(JSON.stringify(data),fields),{id:'id',answer:'ok'});
    for(const text of [JSON.stringify(data), 'noise\n'+JSON.stringify(data)+'\n{}']) {
      assert.deepEqual(parseJsonResult(text,fields,(x)=>x.meter),{id:'id',answer:'ok',usage:expected});
    }
    assert.deepEqual(parseJsonResult('bad',fields,(x)=>x.meter),{id:null,answer:null,usage:null});
    assert.deepEqual(parseJsonResult(JSON.stringify(data),fields,()=>{throw new Error('bad meter');}),{id:'id',answer:'ok',usage:null});
    for(const value of [null,{},[],{input_tokens:'3',output_tokens:NaN,total_tokens:Infinity}]) assert.equal(normalizeUsage(value),null);
    const s={};recordUsage(s,{input_tokens:2});recordUsage(s,{output_tokens:3});recordUsage(s,null);
    assert.deepEqual(s,{last_usage:null,usage_total:{input_tokens:2,output_tokens:3}});
  });
  const dir=join(h.state,'adapters');mkdirSync(dir);
  // This is an explicit fixture protocol, not evidence about any real backend.
  writeFileSync(join(dir,'meter.mjs'), `export default {
    name:'meter',env:[],fresh:(p)=>[${JSON.stringify(process.execPath)},'-e','console.log('+JSON.stringify(p)+')'],
    resume:(_id,p)=>[${JSON.stringify(process.execPath)},'-e','console.log('+JSON.stringify(p)+')'],
    parse:(text)=>JSON.parse(text)
  };`);
  const turn=(mode,usage,extra={})=>ok(h.run(['meter','t',mode,JSON.stringify({id:'fixture',answer:'ok',usage,...extra})]));
  await h.test('per-turn capture, mixed fields, null turns, failed turns and fresh reset',()=>{
    turn('fresh',{input_tokens:10,output_tokens:2,cost_usd:0.1});
    turn('resume',{input_tokens:5,cached_input_tokens:3,total_tokens:8,cost_usd:0.2});
    let s=h.sessions().t;
    assert.deepEqual(s.last_usage,{input_tokens:5,cached_input_tokens:3,total_tokens:8,cost_usd:0.2});
    const total={input_tokens:15,output_tokens:2,cached_input_tokens:3,total_tokens:8,cost_usd:0.1+0.2};
    assert.deepEqual(s.usage_total,total);
    turn('resume',null);s=h.sessions().t;assert.equal(s.last_usage,null);assert.deepEqual(s.usage_total,total);
    const failed=h.run(['meter','t','resume',JSON.stringify({id:'fixture',answer:null,usage:{input_tokens:1}})]);
    ok(failed,3);assert.equal(h.sessions().t.usage_total.input_tokens,16);
    turn('fresh',{output_tokens:4});assert.deepEqual(h.sessions().t.usage_total,{output_tokens:4});
    turn('fresh',null);assert.equal(h.sessions().t.usage_total,null);assert.equal(h.sessions().t.last_usage,null);
    const failedFresh=h.run(['meter','t','fresh',JSON.stringify({id:null,answer:null,usage:{input_tokens:2}})]);
    ok(failedFresh,1);assert.deepEqual(h.sessions().t.usage_total,{input_tokens:2});
    const listed=JSON.parse(ok(h.run(['list','--json'])).out).threads[0];assert.deepEqual(listed.last_usage,{input_tokens:2});
  });
  await h.test('legacy totals and unverified built-in usage remain safe',()=>{
    h.seed({t:{backend:'meter',confirmed:true,native_session_id:'old'}});
    turn('resume',{total_tokens:7});assert.deepEqual(h.sessions().t.usage_total,{total_tokens:7});
    h.executable('agy',`console.log('{"conversation_id":"id","response":"ok","usage":{"input_tokens":999}}');`);
    ok(h.run(['agy','builtin','fresh','p']));
    assert.equal(h.sessions().builtin.last_usage,null);
    assert.equal(h.sessions().builtin.usage_total,null);
  });
}finally{h.finish();}
