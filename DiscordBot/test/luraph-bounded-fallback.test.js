'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {runLuraph}=require('../src/luraph');
const {tryArchive147}=require('../src/luraph-archive');
const src='-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]\n-- LPH'+ 'x'.repeat(1100)+'\nreturn 1';
async function dir(t){const d=await fs.mkdtemp(path.join(os.tmpdir(),'lph-bounded-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));return d;}
test('only a primary timeout triggers a bounded analysis, distinctly labelled',async t=>{
 const d=await dir(t), input=path.join(d,'in');await fs.writeFile(input,src);let calls=[];
 const result=await runLuraph(input,path.join(d,'out'),{timeoutMs:30000,tryArchive147:async(_source,_work,opts)=>{
   calls.push(opts.archiveBoundedLift===true);
   if(!opts.archiveBoundedLift){opts.onArchiveTimeout();return null;}
   assert.ok(opts.archiveTimeoutMs<=20000);return {bytes:Buffer.from('-- VM analysis only\nreturn 1\n'),partial:true,vmAnalysis:true};
 }});
 assert.deepEqual(calls,[false,true]); assert.equal(result.luraphMode,'vm_analysis');
 assert.match(await fs.readFile(result.outputPath,'utf8'),/VM analysis only/);
});
test('normal failure does not trigger a retry and does not claim analysis',async t=>{
 const d=await dir(t),input=path.join(d,'in');await fs.writeFile(input,src);let calls=0;
 const r=await runLuraph(input,path.join(d,'out'),{timeoutMs:30000,tryArchive147:async()=>{calls++;return null;}});
 assert.equal(calls,1);assert.notEqual(r.luraphMode,'vm_analysis');
});
test('bounded result requires valid candidate, passes the fixed flag and carries a warning', {skip:process.platform!=='linux'},async t=>{
 const d=await dir(t);let first=true;
 const fake=async(_command,args)=>{
   if(first){first=false;assert.ok(args.includes('--bounded-lift'));await fs.writeFile(path.join(args[1],'result.luau'),'return 1\n');return {stderr:'LURAPH_ENGINE_READY\nLURAPH_RESULT_KIND=devirt\n'};}
   return {stdout:'OK\n'};
 };
 const r=await tryArchive147(Buffer.from(src),d,{archiveBoundedLift:true,archiveRunProcess:fake});
 assert.equal(r.vmAnalysis,true);assert.equal(r.partial,true);assert.match(r.bytes.toString(),/NOT recovered application source/);
});
test('backend timeouts are reported without exposing engine stderr', {skip:process.platform!=='linux'},async t=>{
 const d=await dir(t);let called=0;
 const r=await tryArchive147(Buffer.from(src),d,{onArchiveTimeout:()=>called++,archiveRunProcess:async()=>{throw Object.assign(new Error('secret'),{code:'ETIMEDOUT'});}});
 assert.equal(r,null);assert.equal(called,1);
});
test('a failed capture is partial even if its lifted snapshot has no devirt errors', {skip:process.platform!=='linux'},async t=>{
 const d=await dir(t);let first=true;
 const fake=async(_command,args)=>{
  if(first){first=false;await fs.writeFile(path.join(args[1],'result.luau'),'return 1\n');return {stderr:'LURAPH_ENGINE_READY\n[*] run status: script error: example\nLURAPH_RESULT_KIND=devirt\n'};}
  return {stdout:'OK\n'};
 };
 const result=await tryArchive147(Buffer.from(src),d,{archiveRunProcess:fake});
 assert.equal(result.partial,true);assert.match(result.bytes.toString(),/Partial, unverified/);
});
test('a finished capture is not marked partial solely by its run status', {skip:process.platform!=='linux'},async t=>{
 const d=await dir(t);let first=true;
 const fake=async(_command,args)=>{
  if(first){first=false;await fs.writeFile(path.join(args[1],'result.luau'),'return 1\n');return {stderr:'LURAPH_ENGINE_READY\n[*] run status: finished\nLURAPH_RESULT_KIND=devirt\n'};}
  return {stdout:'OK\n'};
 };
 const result=await tryArchive147(Buffer.from(src),d,{archiveRunProcess:fake});assert.equal(result.partial,false);
});
test('bounded analysis summary contains only fixed diagnostics and bounded numbers',()=>{
 const {boundedSummary}=require('../src/luraph-archive');
 const stderr='[*]   10 functions, 12 unlifted blocks, 12 unstructured jumps, 0 new constant requests (5.7s)\n[*] run status: script error: secret user code\n';
 assert.equal(boundedSummary(stderr),'-- Capture: incomplete; functions: 10; unlifted blocks: 12; unstructured jumps: 12. Counts describe this partial analysis, not recovery coverage.\n');
 assert.doesNotMatch(boundedSummary(stderr),/secret|user code/);
 assert.match(boundedSummary('[*] run status: finished\n'),/Capture: finished/);
 assert.match(boundedSummary('[*] run status: finished with secret\n'),/Capture: incomplete/);
 assert.match(boundedSummary('nothing useful'),/Capture: unknown/);
 assert.doesNotMatch(boundedSummary('[*]   999999999999999 functions, 1 unlifted blocks, 1 unstructured jumps, 0 new constant requests\n'),/functions:/);
});
test('bounded archive embeds a safe status and count summary', {skip:process.platform!=='linux'},async t=>{
 const d=await dir(t);let first=true;
 const fake=async(_command,args)=>{
  if(first){first=false;await fs.writeFile(path.join(args[1],'result.luau'),'return 1\n');return {stderr:'LURAPH_ENGINE_READY\n[*]   10 functions, 12 unlifted blocks, 12 unstructured jumps, 0 new constant requests (5.7s)\n[*] run status: script error: secret\nLURAPH_RESULT_KIND=devirt\n'};}
  return {stdout:'OK\n'};
 };
 const r=await tryArchive147(Buffer.from(src),d,{archiveBoundedLift:true,archiveRunProcess:fake});
 const body=r.bytes.toString();assert.match(body,/Capture: incomplete; functions: 10; unlifted blocks: 12; unstructured jumps: 12/);assert.doesNotMatch(body,/secret/);assert.equal(r.partial,true);
});
test('missing or ambiguous capture status is never reported as a full candidate', {skip:process.platform!=='linux'},async t=>{
 for (const status of ['', '[*] run status: finished with an error\n']) {
  const d=await dir(t);let first=true;
  const fake=async(_command,args)=>{if(first){first=false;await fs.writeFile(path.join(args[1],'result.luau'),'return 1\n');return {stderr:`LURAPH_ENGINE_READY\n${status}LURAPH_RESULT_KIND=devirt\n`};}return {stdout:'OK\n'};};
  const result=await tryArchive147(Buffer.from(src),d,{archiveRunProcess:fake});assert.equal(result.partial,true);
 }
});
test('bounded timeout can return only a validated atomic checkpoint', {skip:process.platform!=='linux'},async t=>{
 const d=await dir(t);let calls=0;
 const fake=async(_command,args)=>{
  if(++calls===1){await fs.writeFile(path.join(args[1],'bounded-checkpoint.luau'),'-- deobfuscated by kfc\nreturn 1\n');throw Object.assign(new Error('timeout'),{code:'ETIMEDOUT',stdout:'',stderr:'LURAPH_ENGINE_READY\n[*] checkpoint stats: 2 functions, 3 unlifted blocks, 4 unstructured jumps\nLURAPH_CHECKPOINT_READY\n'});}
  assert.match(args.join(' '),/luraph-layout-check/);return {stdout:'OK\n'};
 };
 const r=await tryArchive147(Buffer.from(src),d,{archiveBoundedLift:true,archiveRunProcess:fake});
 assert.equal(r.vmAnalysis,true);assert.equal(r.partial,true);const text=r.bytes.toString();assert.match(text,/Worker timed out; the last complete checkpoint/);assert.match(text,/functions: 2; unlifted blocks: 3; unstructured jumps: 4/);assert.doesNotMatch(text,/deobfuscated by kfc/);
});
test('bounded checkpoint rejects missing markers, non-timeout errors, symlinks and bad syntax', {skip:process.platform!=='linux'},async t=>{
 for(const kind of ['no-ready','no-checkpoint','exit','symlink','syntax']){
  const d=await dir(t);let calls=0;
  const fake=async(_command,args)=>{
   if(++calls===1){const file=path.join(args[1],'bounded-checkpoint.luau');
    if(kind==='symlink')await fs.symlink('/etc/passwd',file);else await fs.writeFile(file,'return 1\n');
    const ready=kind==='no-ready'?'':'LURAPH_ENGINE_READY\n';const checkpoint=kind==='no-checkpoint'?'':'LURAPH_CHECKPOINT_READY\n';
    throw Object.assign(new Error('failed'),{code:kind==='exit'?'ENGINE_EXIT':'ETIMEDOUT',stdout:'',stderr:ready+checkpoint});
   }
   return {stdout:kind==='syntax'?'FAIL\n':'OK\n'};
  };
  assert.equal(await tryArchive147(Buffer.from(src),d,{archiveBoundedLift:true,archiveRunProcess:fake}),null,kind);
 }
});
test('a successful final bounded output takes priority over an earlier checkpoint', {skip:process.platform!=='linux'},async t=>{
 const d=await dir(t);let calls=0;
 const fake=async(_command,args)=>{
  if(++calls===1){await fs.writeFile(path.join(args[1],'bounded-checkpoint.luau'),'return 1\n');await fs.writeFile(path.join(args[1],'result.luau'),'return 2\n');return {stderr:'LURAPH_ENGINE_READY\nLURAPH_CHECKPOINT_READY\n[*] run status: finished\nLURAPH_RESULT_KIND=devirt\n'};}
  return {stdout:'OK\n'};
 };
 const result=await tryArchive147(Buffer.from(src),d,{archiveBoundedLift:true,archiveRunProcess:fake});
 assert.match(result.bytes.toString(),/return 2/);assert.doesNotMatch(result.bytes.toString(),/Worker timed out/);
});
test('oversized, malformed or missing checkpoints are rejected', {skip:process.platform!=='linux'},async t=>{
 for(const kind of ['missing','large','nul','utf8']){
  const d=await dir(t);
  const fake=async(_command,args)=>{
   const file=path.join(args[1],'bounded-checkpoint.luau');
   if(kind==='large')await fs.writeFile(file,Buffer.alloc(4*1024*1024+1,65));
   if(kind==='nul')await fs.writeFile(file,Buffer.from([114,0,49]));
   if(kind==='utf8')await fs.writeFile(file,Buffer.from([0xff,0xfe]));
   throw Object.assign(new Error('timeout'),{code:'ETIMEDOUT',stdout:'',stderr:'LURAPH_ENGINE_READY\nLURAPH_CHECKPOINT_READY\n'});
  };
  assert.equal(await tryArchive147(Buffer.from(src),d,{archiveBoundedLift:true,archiveRunProcess:fake}),null,kind);
 }
});
test('checkpoint timeout is refused when stdout contains sensitive output or is unavailable', {skip:process.platform!=='linux'},async t=>{
 for(const stdout of [undefined, 'root:x:0:0:root:/root:/bin/bash\n']){
  const d=await dir(t);
  const fake=async(_command,args,options)=>{
   assert.equal(options.captureFailureStdout,true);
   await fs.writeFile(path.join(args[1],'bounded-checkpoint.luau'),'return 1\n');
   throw Object.assign(new Error('timeout'),{code:'ETIMEDOUT',stdout,stderr:'LURAPH_ENGINE_READY\nLURAPH_CHECKPOINT_READY\n'});
  };
  assert.equal(await tryArchive147(Buffer.from(src),d,{archiveBoundedLift:true,archiveRunProcess:fake}),null);
 }
});
test('ambiguous capture statuses cannot be promoted to finished',()=>{
 const {boundedSummary}=require('../src/luraph-archive');
 assert.match(boundedSummary('[*] run status: finished\n[*] run status: runtime_error\n'),/Capture: incomplete/);
 assert.match(boundedSummary('[*] run status: finished\n'),/Capture: finished/);
 assert.match(boundedSummary(''),/Capture: unknown/);
});
test('checkpoint fifo is rejected without blocking the event loop', {skip:process.platform!=='linux'},async t=>{
 const {execFileSync}=require('node:child_process');const d=await dir(t);
 const fake=async(_command,args)=>{
  execFileSync('mkfifo',[path.join(args[1],'bounded-checkpoint.luau')]);
  throw Object.assign(new Error('timeout'),{code:'ETIMEDOUT',stdout:'',stderr:'LURAPH_ENGINE_READY\nLURAPH_CHECKPOINT_READY\n'});
 };
 assert.equal(await tryArchive147(Buffer.from(src),d,{archiveBoundedLift:true,archiveRunProcess:fake}),null);
});
test('incomplete constant discovery cannot be reported as a full result', {skip:process.platform!=='linux'},async t=>{
 const d=await dir(t);let calls=0;
 const fake=async(_command,args)=>{
  if(++calls===1){await fs.writeFile(path.join(args[1],'result.luau'),'return 1\n');return {stderr:'LURAPH_ENGINE_READY\n[*] run status: finished\nLURAPH_CONSTANTS_INCOMPLETE\nLURAPH_RESULT_KIND=devirt\n'};}
  return {stdout:'OK\n'};
 };
 const result=await tryArchive147(Buffer.from(src),d,{archiveRunProcess:fake});
 assert.equal(result.partial,true);assert.match(result.bytes.toString(),/constants.*incomplete/);
});

test('full v14.7 lift accepts only the sandbox readiness marker when archiveSandboxed is set', {skip:process.platform!=='linux'}, async t => {
 const d=await dir(t);let first=true;
 const fake=async(_command,args)=>{
  if(first){first=false;assert.ok(!args.includes('--unconfined'));await fs.writeFile(path.join(args[1],'result.luau'),'return 1\n');return {stderr:'LURAPH_SANDBOX_READY\nLURAPH_RESULT_KIND=devirt\n[*] run status: finished\n'};}
  return {stdout:'OK\n'};
 };
 const result=await tryArchive147(Buffer.from(src),d,{archiveSandboxed:true,archiveRunProcess:fake});
 assert.equal(result.partial,false);
 assert.match(result.bytes.toString(),/Experimental recovery/);
});
