import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from '../src/server.js';
import {once} from 'node:events';
test('HTTP UI and real worker API produce source and JSON report without running the source',async t=>{
  const logs=[];const server=createServer({logger:event=>logs.push(event)});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}`;
  const page=await fetch(url);assert.equal(page.status,200);const html=await page.text();assert.match(html,/Arena Cleaner/);assert.match(html,/<option value="luau" selected>/);
  const response=await fetch(url+'/api/clean',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:'local L0_1=game:GetService("Players")\nreturn L0_1',dialect:'lua51'})});
  const data=await response.json();assert.equal(response.status,200);assert.equal(data.ok,true);assert.match(data.code,/local players/);assert.equal(data.report.renamedVariables.length,1);assert.ok(data.report.ast.nodes.length>0);assert.ok(data.report.controlFlow.graphs.length>0);assert.ok(data.report.scopeAnalysis.symbolCount>0);
  const bad=await fetch(url+'/api/clean',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:'local x: = 1',dialect:'luau'})});assert.equal(bad.status,400);assert.equal((await bad.json()).code,'PARSE_FAILED');
  const incomplete=await fetch(url+'/api/clean',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:'-- Decompiled by deobfhercules\n{}["Title"] = 1',dialect:'luau'})});
  const invalidOutput=await incomplete.json();assert.equal(incomplete.status,400);assert.equal(invalidOutput.code,'PARSE_FAILED');
  assert.equal(invalidOutput.quality.deobfuscation.status,'not-assessed');
  assert.equal(invalidOutput.quality.deobfuscation.sourceSyntax,'invalid');
  const wrong=await fetch(url+'/api/clean',{method:'POST',body:'return 1'});assert.equal(wrong.status,415);
  const tooLarge=await fetch(url+'/api/clean',{method:'POST',headers:{'content-type':'application/json'},body:'x'.repeat(2*1024*1024+1)});assert.equal(tooLarge.status,413);
  const path=await fetch(url+'/src/server.js');assert.equal(path.status,404);
  assert.ok(logs.some(e=>e.status==='ok'));assert.doesNotMatch(JSON.stringify(logs),/Players|return L0_1/);
});
test('strict HTTP mode rejects an unverified rewrite without returning candidate source',async t=>{
 const server=createServer({logger:()=>{}});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url=`http://127.0.0.1:${server.address().port}`;
 const res=await fetch(url+'/api/clean',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:'local v1=game.Players\nreturn v1',dialect:'lua51',strict:true})});
 const data=await res.json();assert.equal(res.status,400);assert.equal(data.code,'UNVERIFIED_TRANSFORMATION');assert.equal(data.report,undefined);
});
