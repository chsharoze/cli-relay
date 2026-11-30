import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { harness } from './fixtures/interop-harness.mjs';
const h=harness('compatibility');
const fixture=JSON.parse(readFileSync(new URL('./fixtures/compat-1.2.3.json',import.meta.url),'utf8'));
try {
  for(const binary of ['agy','codex','claude','command-code'])h.executable(binary,fixture.backendBody);
  for(const [label,env] of [['plain',{}],['Claude driver',{CLAUDE_CODE_SESSION_ID:'driver-session'}]]) {
    await h.test(`1.2.3 stdout/stderr/exit golden comparison (${label}, ${fixture.cases.length} scenarios)`,()=>{
      for(const c of fixture.cases){
        h.seed(c.sessions);
        const result=h.run(c.args,env);
        result.out=result.out.replaceAll(h.scratch,'<CWD>');result.err=result.err.replaceAll(h.scratch,'<CWD>');
        assert.deepEqual(result,c.expected,c.args.join(' '));
      }
    });
  }
} finally {h.finish();}
