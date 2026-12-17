'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const {runIronBrew2}=require('../src/ironbrew2');
const {cleanIronBrewSource}=require('../src/ironbrew2-cleaner');
const root=path.resolve(__dirname,'../..');
async function temporary(fn){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ib2-router-'));try{return await fn(dir);}finally{fs.rmSync(dir,{recursive:true,force:true});}}

test('Original is preferred and Editon is used only when Original fails',async()=>temporary(async dir=>{
  const input=path.join(dir,'input.lua');fs.writeFileSync(input,'input');
  const calls=[];const original=async(_i,o)=>{calls.push('original');fs.writeFileSync(o,'return 1');return {outputPath:o,size:8};};
  const edition=async(_i,o)=>{calls.push('edition');fs.writeFileSync(o,'return 2');return {outputPath:o,size:8};};
  const stages=[];
  let output=path.join(dir,'a.lua');let result=await runIronBrew2(input,output,{tmpDir:dir,originalRunner:original,editionRunner:edition,cleaner:async()=>null,onProgress:stage=>stages.push(stage)});
  assert.equal(result.engine,'original');assert.deepEqual(calls,['original']);assert.equal(fs.readFileSync(output,'utf8'),'return 1');
  assert.deepEqual(stages,['ironbrew2-original','ironbrew2-cleanup']);
  calls.length=0;stages.length=0;output=path.join(dir,'b.lua');result=await runIronBrew2(input,output,{tmpDir:dir,originalRunner:async()=>{calls.push('original');throw Object.assign(new Error('unsupported'),{code:'IRONBREW2_UNSUPPORTED'});},editionRunner:edition,cleaner:async()=>null,onProgress:stage=>stages.push(stage)});
  assert.equal(result.engine,'edition');assert.deepEqual(calls,['original','edition']);assert.equal(fs.readFileSync(output,'utf8'),'return 2');
  assert.deepEqual(stages,['ironbrew2-original','ironbrew2-edition-fallback','ironbrew2-cleanup']);
}));

test('cleaner renames local roles without touching globals, strings or goto labels',async()=>{
  const source=Buffer.from('local v1 = game:GetService("Players")\nlocal v2 = v1.LocalPlayer\nL0_1 = v2\n::lbl_1::\nprint(v1, v2, "v1", L0_1)\n');
  const out=await cleanIronBrewSource(source,root);assert.ok(out);const text=out.data.toString();
  assert.match(text,/Players/);assert.doesNotMatch(text,/local v1\b/);assert.match(text,/L0_1/);assert.match(text,/"v1"/);assert.match(text,/::lbl_1::/);
});

test('cleaner handles Lua 5.1 L-style locals and parameters but preserves global names',async()=>{
  const source=Buffer.from('local L_1 = game:GetService("Players")\nlocal function test(A0_2) local L2 = A0_2.LocalPlayer; return L2 end\nL0_1 = test(L_1)\nprint(L0_1)\n');
  const out=await cleanIronBrewSource(source,root);assert.ok(out);const text=out.data.toString();
  assert.doesNotMatch(text,/\b(?:L_1|L2|A0_2)\b/);assert.match(text,/\bL0_1\b/);assert.match(text,/Players/);
});

test('cleaner keeps invalid and unsupported source untouched',async()=>{
  assert.equal(await cleanIronBrewSource(Buffer.from('return ('),root),null);
  assert.equal(await cleanIronBrewSource(Buffer.alloc(1024*1024+1,65),root),null);
});

test('Original fixture passes the router and matches source and VM', {skip:!process.env.LUA51}, async()=>temporary(async dir=>{
  const fixtures=path.join(root,'IronBrew2/tests/fixtures/descriptor');
  const source=path.join(fixtures,'trusted.lua'),vm=path.join(fixtures,'trusted.obfuscated.lua'),out=path.join(dir,'candidate.lua');
  const result=await runIronBrew2(vm,out,{tmpDir:dir});assert.equal(result.engine,'original');
  const run=p=>cp.execFileSync(process.env.LUA51,[p],{encoding:'utf8'});
  assert.equal(run(source),run(vm));assert.equal(run(vm),run(out));
}));

test('cleaner preserves trusted synthetic Lua behavior including shadowing and captures', {skip:!process.env.LUA51}, async()=>temporary(async dir=>{
  const source=Buffer.from('local game={GetService=function(_,name) return name end}\nlocal v1=game:GetService("Players")\nlocal function closure() return v1 end\ndo local v1="shadow"; print(v1, closure()) end\nprint(v1, closure(), "v1")\n');
  const out=await cleanIronBrewSource(source,root);assert.ok(out);const before=path.join(dir,'before.lua'),after=path.join(dir,'after.lua');fs.writeFileSync(before,source);fs.writeFileSync(after,out.data);
  assert.equal(cp.execFileSync(process.env.LUA51,[before],{encoding:'utf8'}),cp.execFileSync(process.env.LUA51,[after],{encoding:'utf8'}));
}));
